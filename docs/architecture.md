# Архитектура — Портал коллекционеров автомобильных номеров (platecoll)

> Статус: черновик v1 (на подтверждении)
> Дата: 2026-12-26
> Основание: `tz/01-portal-mvp.md`
> База: каркас Platecoll (Nest.js + Nuxt 3 SSR + PostgreSQL + S3)

## 1. Общая схема

```
                        Internet
                           │
                    ┌──────▼──────┐
                    │  nginx-proxy │  (общий reverse-proxy + acme-companion,
                    │  + TLS/LE    │   VIRTUAL_HOST=platecoll.ru)
                    └──────┬──────┘
                    ┌──────▼──────┐
                    │  edge-nginx  │  (docker/nginx, LB: upstream blue+green,
                    │              │   healthcheck, proxy_next_upstream)
                    └──┬───────┬───┘
              HTTP :3000│       │/api/** (proxy_pass)
                    ┌──▼───┐ ┌─▼────┐
                    │ Nuxt │ │ Nest │   frontend-blue/green :3000
                    │  SSR │ │  API │   backend-blue/green :3001
                    └──┬───┘ └─┬────┘
                       │       │
              ┌────────▼───────▼─────────┐
              │  PostgreSQL 16 (общий)   │
              │  MinIO (S3, общий)       │
              └──────────────────────────┘

  Внешние вызовы (исходящие): smtp sm48.hosting.reg.ru (письма),
  API ЦБ РФ (курс), API перевода, парсер worldlicenseplates.com/francoplaque.fr
```

- Схема деплоя и blue-green слоты наследуются из каркаса (edge-nginx, `deploy_0downtime.sh`, healthcheck `/api/health`, rollback).
- **edge-nginx = балансировщик (LB):** единый `upstream` блок с обеими парами слотов (frontend+backend), `least_conn`, `proxy_next_upstream error timeout http_502/503`, пассивные healthchecks (`max_fails=3 fail_timeout=30s`) на `/api/health` и `/`; деплой — не перезапись upstream-файла, а сдвиг весов (active weight=100, standby weight=0 → плавный перевод, откат = обратные веса). Active/standby состояние — в `docker/.active-slot`, веса генерируются деплой-скриптом (см. architecture-review п.2–3).
- Общий PostgreSQL и MinIO — как в каркасе (вне слотов), слоты подключаются по alias.
- Нагрузка 100–500 пользователей/мин — скромная; вертикального масштаба одного VDS + кэшей достаточно (см. §8).

## 2. Модули backend (Nest, порт 3001)

| Модуль | Назначение | Ключевые компоненты |
|---|---|---|
| `catalog` | Справочник: страны, периоды, типы, категории типов, группы стран, определения атрибутов, фото-эталон. **Реализован (задача 03)** | `entities/`, `catalog.service.ts` (публичное чтение, витрина без N+1), `catalog.controller.ts`, `catalog-admin.controller.ts` + `catalog-admin.service.ts` (admin CRUD под JwtAuthGuard+AdminGuard, мутации в audit_log), `type-filters.ts` (сборка фильтров списка типов), `slug.util.ts` (транслит-slug) |
| `import` | Парсер-импорт worldlicenseplates/francoplaque/avtonomer | `import.service.ts` (фоновая задача), `import-jobs` (состояние в БД), `sources/*.ts` (по источнику адаптер); источники — управляемый админом список, первичное наполнение + ручные запуски, «проверить ресурс» = dry-run, без авто-отслеживания |
| `collections` | Экземпляры пользователей, фото (1–2), статусы, уникальность | `collection-instance.entity.ts`, `collections.service.ts` |
| `listings` | Отображение/конверсия объявлений «продам» (сущности listing НЕТ: статус + `priceRub` на CollectionInstance) | `cbr.service.ts` (курс ЦБ + кэш), `settings.service.ts` (ручной курс и % админа) |
| `messages` | Внутренние сообщения пользователь↔пользователь | `message.entity.ts`, WebSocket не требуется (polling/refresh) |
| `feedback` | Форма обратной связи (авторизованные) | сохранение в БД + письмо админу |
| `rarity` | Автопересчёт редкости 0–10 + override админа | `rarity.service.ts` (event-based + ночной full recount) |
| `mailer` | SMTP `sm48.hosting.reg.ru` | `nodemailer`, шаблоны активации/фидбека |
| `i18n-content` | Автоперевод контента справочника (ru→en) | `translation.service.ts` (провайдер — см. §7.3), таблица `translations` |
| `users`, `auth`, `files`, `health` | Из каркаса без изменений + расширение User (emailVerified, avatarFileId, about) | — |

Общие правила: все новые эндпоинты под `/api/*`; чтение каталога — публичное; запись — по ролям (`admin` — каталог/импорт/фидбек, `user` — коллекции/объявления/сообщения).

## 3. Модель данных

```mermaid
erDiagram
    COUNTRY ||--o{ PERIOD : has
    PERIOD ||--o{ PLATE_TYPE : has (страна — через период)
    TYPE_CATEGORY ||--o{ PLATE_TYPE : classifies
    PLATE_TYPE ||--o{ COLLECTION_INSTANCE : refers
    PLATE_TYPE ||--o{ FILE : "эталон (via file_id)"
    USER ||--o{ COLLECTION_INSTANCE : owns
    COLLECTION_INSTANCE ||--o{ FILE : "1-2 фото (instance_photos)"
    COLLECTION_INSTANCE ||--o{ MESSAGE : "контекст"
    USER ||--o{ MESSAGE : "from/to"
    USER ||--o{ FEEDBACK_MESSAGE : writes
    USER ||--o{ EMAIL_ACTIVATION : has
    PLATE_TYPE ||--o{ TRANSLATION : translated
    COUNTRY ||--o{ TRANSLATION : translated
```

Сущности (TypeORM, миграции для prod; колонки в БД — camelCase по конвенции каркаса, здесь в бизнес-именах):

- **Country** — `id, slug*, name_ru, name_en, code (ISO-2), flag_file_id, sort, continent (фильтруемая колонка — иерархия каталога), status (current/former/territory), parent_country_id (nullable — дочерние территории)`. Уник. `slug`. Решения 2026-12-26 (пользователь/оркестратор): continent и status — колонками; дочерние сущности — отдельные Country с parent; группы стран — M:N-таблицы.
- **CountryGroup / CountryGroupMember** — реестр групп («СНГ», «ЕС», …) и членство; привязка определений атрибутов к группам.
- **Period** — `id, country_id*, from_year, to_year, title_ru, title_en`. Напр. «1932–1936».
- **TypeCategory** — `id, slug*, name_ru, name_en, is_system` (системные: гражданский/дипломатический/военный/полиция; админ добавляет свои).
- **PlateType** — `id, period_id*, type_category_id*, form (rect|square|other, nullable), region (nullable string → в v2 словарь), rarity (0–10, при импорте NULL — решение 2026-12-26), rarity_manual (bool), attrs_jsonb (расширяемые атрибуты по аналитике), reference_file_id (фото-эталон — FK на `file`, в коде `referenceFileId`), slug*, source_ref (источник+страница+якорь, для upsert), imported_at, edited_fields (список полей, правленных вручную)`. Страна наследуется от периода (`country_id` дублированием не хранится — см. architecture-review п.4); фильтрация по стране — через join с Period. Поля «название» у PlateType НЕТ намеренно (решение пользователя: названия типов не переводятся; переводы описаний — задача 10).
- **PlateTypeAttributeDef** — реестр определений расширяемых атрибутов (таблица, решение пользователя 2026-12-26): ключ, название ru/en, тип значения, обязательность по группе стран (`country_group_id`), порядок отображения; админ расширяет через UI.
- **CollectionInstance** — `id, user_id*, plate_type_id*, number (varchar 32), status (in_collection|want|for_exchange|for_sale)*, price_rub (nullable; CHECK: не-NULL и >0 только при for_sale), comment, created_at, updated_at`. Частичный unique-индекс: `(plate_type_id, number)` где `status='in_collection'`; в PG numeric→string конвертится трансформером entity.
- **InstancePhoto** — `id, instance_id*, file_id*, sort` (валидация 1–2 на сервисном уровне).
- **Message** — `id, from_user_id* (всегда из JWT, клиентом не передаётся), to_user_id*, body, plate_type_id (nullable, контекст), instance_id (nullable), read_at, created_at`. Чтение/создание — только участники переписки (см. architecture-review п.9). Nullable-контекст — БЕЗ FK (софт-ссылки: контекст-объект может быть удалён; решение дуальной проверки 2026-12-26).
- **FeedbackMessage** — `id, user_id*, body, status (new|done), emailed_at, created_at`.
- **EmailActivation** — `id, user_id*, token*, expires_at, used_at`.
- **Translation** — `id, entity (country|plate_type|...), entity_id, field, lang (en), value, source (auto|manual)` — заполняется авто-переводом, админ может править (source=manual).
- **AppSettings** — `key (pk), value, updated_by, updated_at` — настройки валюты: `rate_usd_manual`, `rate_eur_manual` (override автокурса), `rate_margin_percent` (дефолт 10). Ручной курс приоритетнее ЦБ; % применяется всегда; меняется в админке без перезапуска.
- **ImportJob** — `id, source_id*, params_jsonb, mode (dry_run|apply), status (queued|running|done|failed), stats_jsonb, created_by, created_at, finished_at`.
- **ImportSource** — `id, name, url, adapter (worldlicenseplates|francoplaque|avtonomer|custom), enabled, last_check_at, last_import_at, notes` — управляемый админом список референсов (добавить/отключить); авто-отслеживание изменений источников не ведётся.

Наследуется из каркаса: `User` (+ поля `email_verified`, `avatar_file_id`, `about`), `File`.

## 4. API (поверх существующих auth/users/files/health)

| Метод | Endpoint | Доступ | Назначение |
|---|---|---|---|
| GET | `/api/catalog/countries` | публично | список стран (+счётчики типов) |
| GET | `/api/catalog/countries/:slug` | публично | страна + её периоды |
| GET | `/api/catalog/periods/:id` | публично | период + его типы (маршрут SSR-страницы периода) |
| GET | `/api/catalog/types` | публично | фильтры: country (slug или id), period, category (slug или id), form, region, rarityMin/rarityMax, q; пагинация (limit/offset) → `{items, total}` |
| GET | `/api/catalog/types/:slug` | публично | тип + категория + период + страна + фото-эталон (`referenceFile`) + витрина (агрегаты/списки по статусам) |
| POST/PATCH/DELETE | `/api/catalog/countries[/:id]`, `/periods[/:id]`, `/types[/:id]`, `/categories[/:id]`, `/country-groups[/:id]` (+ `/country-groups/:id/members`), `/attribute-defs[/:id]` | admin (JwtAuthGuard+AdminGuard) | CRUD справочника; мутации пишутся в audit_log |
| GET | `/api/catalog/categories[/:id]`, `/country-groups[/:id]`, `/attribute-defs[/:id]` | admin (JwtAuthGuard+AdminGuard) | чтение справочников для админ-UI |
| POST | `/api/catalog/types/:id/rarity` | admin (JwtAuthGuard+AdminGuard) | ручная редкость (rarity_manual=true) |
| POST | `/api/import/jobs` | admin | запуск импорта (source, scope) |
| GET | `/api/import/jobs` | admin | статус/прогресс |
| POST | `/api/collections/instances` | user | создать экземпляр (валидация: фото 1–2, статус из набора, дубликат → 409) |
| PATCH/DELETE | `/api/collections/instances/:id` | owner | правка/удаление |
| GET | `/api/collections/instances?userId=` | публично | коллекция публичного профиля |
| GET | `/api/users/:id` | публично | профиль: ник, аватар, about, счётчики |
| GET/POST | `/api/messages` | user | входящие/исходящие/отправка |
| POST | `/api/feedback` | user | обратная связь (БД + email админу) |
| GET | `/api/admin/feedback` | admin | список фидбеков |
| GET | `/api/rates/current` | публично | текущий курс ЦБ (кэш) |

Витрина (`/api/catalog/types/:slug`) отдаёт агрегаты одним запросом: `{type, category, period, country, referenceFile, showcase: {ownersCount, owners[], want[], sale[]}}` — без N+1. Статусы экземпляров в витрине маппятся из единого набора `in_collection/want/for_exchange/for_sale`: `in_collection` → owners (дедуп по пользователю), `want` → want, `for_sale` → sale.

Поиск `q` в списке типов (`GET /api/catalog/types`): регистронезависимый contains по **slug и region** (`LOWER(...) LIKE LOWER(...)` с `%q%` — портируемо между SQLite и PostgreSQL; ILIKE не используется, его нет в SQLite). Сборка условий — `type-filters.ts`.

Модуль `files` используется каталогом только через `referenceFileId` на PlateType (FK → `file`): эталонное фото типа отдаётся как `referenceFile {id, fileKey}`; отдельной привязки файлов через API каталога нет (DTO принимают `referenceFileId`).

## 5. Ключевые механизмы

### 5.1 Импорт-парсер
- Режимы: первичное наполнение (парсинг и копирование референсов на старте) + ручные запуски по запросу админа; авто-отслеживания изменений ресурсов-референсов нет.
- Источники — управляемый админом список `import_sources` (добавить/отключить).
- **«Проверить ресурс»** — dry-run: доступность + отчёт (страницы, новые/изменённые записи, ошибки) без записи в БД; применение — отдельный запуск с `mode=apply`.
- Админ запускает джобу (source, scope: страна/всё) → `ImportJob(queued)` → фоновая обработка (в MVP — очередь в памяти процесса + `@nestjs/schedule`; BullMQ/Redis не нужен при такой частоте).
- Адаптеры источников: `worldlicenseplates.ts` (обход страниц стран, извлечение периодов/типов/фото), `francoplaque.ts` (Европа), `avtonomer.ts` (советские, доп. поля).
- Идемпотентность: upsert по натуральному ключу `(country, period, type_title)` + `source_ref` (источник, страница, якорь) для устойчивой связи с записью источника; фото скачиваются в S3, дедуп по контрольной сумме; повторный запуск обновляет, не дублирует.
- **Политика перезаписи:** поля, правленные админом вручную (`edited_fields`), импортом не перетираются; импорт обновляет только не-правленные поля (см. architecture-review п.8).
- **Безопасность импорта (SSRF):** белый список доменов источников (только `import_sources`), протокол http(s), запрет IP-литералов/внутренних подсетей, лимиты времени/размера/типов контента, редиректы проверяются повторно; dry-run не пишет в S3 и не меняет БД (см. architecture-review п.1).
- **Джобы — владение через БД:** очередь в памяти процесса, но claim джобы — атомарный UPDATE строки `ImportJob`; при старте слота джобы в статусе `running` со сбросом heartbeat переоформляются в `queued`; один активный слот обрабатывает, standby не стартует чужие джобы (см. architecture-review п.2).
- **Миграции — вне слотов:** в prod миграции запускаются отдельным шагом деплоя до старта нового слота (не `migrationsRun` из каждого экземпляра); изменения схемы — expand/contract, обратно-совместимые (см. architecture-review п.3).
- Темп: задержка между запросами ~1–2 с, таймауты, обработка ошибок страницы не роняет джобу (ошибки копятся в `stats_jsonb`).
- Результат: записи каталога + `Translation`-задачи на авто-перевод en.

### 5.2 Редкость
- Формула авто-расчёта (базовая, уточняется на реализации): `rarity = clamp(10 - floor(log2(owners+1)*2), 0, 10)` — 0 владельцев → 10, рост владельцев снижает балл; точные пороги — в конфиге.
- Триггеры пересчёта: изменение статусов/удаление экземпляров (асинхронно, post-processing) + ночной полный пересчёт (cron 03:00).
- Старт: при импорте/создании rarity=NULL (решение 2026-12-26); балл появляется после первого пересчёта (событие появления/исчезновения владельца или ночной recount): «0 владельцев → 10».
- `rarity_manual=true` — автопересчёт для записи пропускается.

### 5.3 Валюты
- Цена хранится только в RUB (`price_rub`).
- Курс: `cbr.service.ts` тянет дневной курс ЦБ (XML/JSON API), кэш в памяти + диск на 24 ч; при недоступности — последний кэш.
- **Админ-настройки (таблица `app_settings`)**: `rate_usd_manual`, `rate_eur_manual` (override автозагрузки, приоритет выше ЦБ), `rate_margin_percent` (процент к курсу, дефолт 10). Ручной курс админа применяется и при недоступности ЦБ.
- Отображение: `price_currency = price_rub / (эффективный_курс)`, где `эффективный_курс = (курс_админа | курс_ЦБ) × (1 + %/100)`; дефолт — курс ЦБ + 10% (семантика подтверждена пользователем 2026-12-26). Округление — вверх, до целых/копеек по валюте.

### 5.4 i18n
- Интерфейс: `@nuxtjs/i18n`, дефолт `ru` без префикса, EN — префикс `/en`. Словари в репозитории.
- Контент (страны, типы): поля `*_ru` в основных таблицах, переводы в `translations` (en). На страницах SSR подставляется язык запроса; отсутствие перевода → русский.
- Авто-перевод: фоновая задача после импорта/правки админом; провайдер — **открытое решение** (LibreTranslate self-host / API-провайдер); кэш результата, ручная правка админом не перетирается.

### 5.5 Безопасность (обязательный раздел, уровень — современный)

Реализация по чек-листу OWASP-ориентированного уровня:
- **Аутентификация/сессии:** JWT httpOnly cookie (`Secure` в проде, `SameSite=Lax`), 24h TTL, сложность пароля, защита от брутфорса (throttler на auth: 5/мин/IP + временный блок).
- **Авторизация:** RBAC admin/user (`RolesGuard` каркаса) + проверки владения на уровне сервиса (каждый экземпляр/объявление/сообщение — свой/участник; `from_user_id` только из JWT).
- **Валидация ввода:** DTO + `class-validator`/whitelist на всех эндпоинтах; ограничение длин/форматов (номер ≤32 симв., тело сообщения ≤2000, фидбек ≤4000).
- **XSS/CSRF:** экранирование Vue по умолчанию (без `v-html` на пользовательских данных); CSP-заголовки (helmet на Nest + meta/CSP в Nuxt), CSRF-безопасность через SameSite=Lax + отсутствие cookie-запросов на мутирующие с чужих доменов; CORS_ORIGIN — строгий белый список.
- **Security-заголовки:** helmet (Nest), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, HSTS на edge-nginx.
- **SSRF (импорт):** белый список доменов из `import_sources`, запрет IP-литералов/внутренних сетей, лимиты времени/размера, перепроверка редиректов; dry-run без записи (см. §5.1).
- **Загрузки файлов:** whitelist MIME (jpeg/png/webp), лимит размера, рандомные ключи S3, фото экземпляров 1–2 на уровне сервиса.
- **SQL/ORM:** TypeORM (параметризация), без сырых строк; миграции только через CLI/деплой.
- **Секреты:** SOPS+age (схема каркаса), `.env.local` вне git, JWT_SECRET рандомный в проде; в логи секреты не попадают.
- **Зависимости:** `npm audit` (fail on high/critical) в CI-гейте; lockfile в репо.
- **Аудит админ-действий:** таблица `audit_log` (кто/что/когда: каталог, импорт, настройки валюты, пользователи) — просмотр в админке.
- **Данные/приватность:** email не публикуется, переписка только участникам, право на удаление экземпляров у владельца; бэкапы шифруются (age) перед off-host выгрузкой.
- **Rate limiting:** throttler на auth/feedback/messages (без ограничения чтения каталога).

Автомодерация контента: уникальность «в коллекции», проверки форматов — см. §5.1–5.3. Публичные данные профиля: ник/аватар/about/коллекции/объявления; email не публикуется.

## 6. Frontend (Nuxt 3 SSR, порт 3000)

Страницы (history-роутинг):

| Маршрут | Описание |
|---|---|
| `/` | главная: поиск + популярные страны/типы |
| `/catalog` | все страны (счётчики) |
| `/catalog/:country` | страна: периоды + типы |
| `/plates/:slug` | страница типа: атрибуты, эталон, витрина, действия (хочу/есть/продам/написать) |
| `/users/:id` | публичный профиль |
| `/me` | ЛК (вкладки: коллекция, сообщения, профиль) |
| `/login`, `/register`, `/activate/:token` | auth-страницы |
| `/feedback` | форма обратной связи (авторизованным) |
| `/admin/**` | существующая админка + разделы: Каталог, Импорт, Фидбек |

Компоненты: `PlateCard`, `ShowcaseTabs` (есть/хочу/продают), `InstanceCard` (фото+статус), `PriceTag` (RUB+USD/EUR), `LangSwitch`.

Кэширование SSR: nitro `routeRules` SWR для `/catalog/**` и `/plates/**` (TTL 60–300 с) — снимает нагрузку витрин; персональные страницы без кэша.

## 7. Инфраструктура и деплой

### 7.1 Сервер `157.228.170.91` (новый)
- SSH: новая пара ключей (генерация при настройке, pub на сервер, приватный — в `~/.ssh/` локально; в CI — секрет).
- Ansible playbook каркаса: Docker + nginx-proxy + acme + деплой (адаптация inventory/vars под новый хост/домен).
- Домен `platecoll.ru` → A-запись на `157.228.170.91` (DNS у reg.ru; **открытый вопрос — доступ к DNS-панели**). TLS — letsencrypt (acme-companion).

### 7.2 CI/CD
- Репозиторий GitHub `eSCOREd1712/platecoll` (приватный → публичный после релиза).
- GitHub Actions: на push в `master` → **gate: typecheck + unit-тесты (деплой запрещён при падении)** → build 2 образов (frontend/backend) → push в GHCR → deploy-джоб по SSH: `docker/deploy_0downtime.sh --pull` (адаптация скрипта каркаса: GHCR вместо GitLab Registry, IMAGE_SHA-схема сохраняется). E2E — вне CI-гейта (CDP-браузер, см. каркас), прогон перед деплоем вручную/по команде.
- Ручной деплой с машины: `deploy_local.sh` (адаптация: GHCR + SSH-профиль нового сервера).
- Telegram-нотификации деплоя — как в каркасе (опция).

### 7.3 Внешние сервисы
- SMTP: `sm48.hosting.reg.ru` (reg.ru), порт/креды — у пользователя; From: `noreply@platecoll.ru`.
- **S3-бакет — префиксы доступа:** `public/` (эталоны, фото экземпляров, аватары — публичное чтение по продукту) и `private/` (только presigned); SWR-кэш SSR — только публичные данные, персональное состояние (ЛК, сообщения) не кэшируется (см. architecture-review п.6).
- **Резервное копирование (до запуска на пользователей):** off-host бэкап PostgreSQL (`pg_dump` по cron на другой хост) + зеркалирование MinIO; RPO/RTO определить на этапе инфры; регулярная проверка восстановления (см. architecture-review п.5).
- Курс ЦБ: официальный API ЦБ РФ (бесплатный, без ключа).
- Перевод: LibreTranslate self-host (тот же сервер, без внешних ключей) — предпочтительно; альтернатива — внешний API. **Требует подтверждения** (см. открытые вопросы).
- S3: MinIO в compose на том же сервере (бакет `platecoll`), public-доступ на чтение фото через presigned/публичный bucket-policy.

## 8. Нагрузка и ёмкость (100–500 польз./мин)

- Ориентир ~2–8 rps — **предварительная оценка** (предположение ~1 запрос/польз./мин; SSR добавляет внутренний трафик frontend→backend). Перед фиксацией ёмкости — нагрузочный тест на реалистичном каталоге. Стартовый VDS 4 vCPU / 8 GB — с запасом.
- Уровни экономии: SWR-кэш витрин (основная доля запросов — чтение каталога), пул соединений PG (10–20), кэш курса ЦБ в памяти.
- Рост: первая точка масштабирования — вынос MinIO; вторая — Redis для кэшей; обе — за пределами MVP.

## 9. Ограничения и риски (архитектурные)

- Парсер сторонних сайтов: структура страниц может меняться → адаптеры изолированы, джоба не роняет каталог; юр. вопрос контента — из ТЗ.
- Автоперевод: качество и лимиты → кэш + ручная правка.
- Частичные (partial) уникальные индексы SQLite поддерживает (с 3.8.0), ограничение может быть в конкретном драйвере/версии TypeORM — проверить при реализации; логика уникальности дублируется на сервисном уровне независимо от индекса (см. architecture-review п.11).
- WebSocket для сообщений не заводим (polling достаточен при такой нагрузке) — пересмотр при переходе к сделкам (v2).

## 10. Открытые вопросы (архитектура)

1. **Переводчик**: LibreTranslate self-host (без внешних ключей, качество среднее) vs внешний API (Google/DeepL/Yandex — качество выше, лимиты/оплата)? Рекомендую начать с self-host, заменить при необходимости.
2. **Формула редкости**: базовая `10 - floor(log2(owners+1)*2)` — устроит? (или задать таблицу порогов: 1 владелец → 10, 2–3 → 9, и т.д.)
3. ~~Курс «+10%»~~ — решено 2026-12-26: эффективный курс = курс ЦБ × (1 + %/100), дефолт 10%; админ может задать курс вручную и/или изменить процент (таблица `app_settings`).
4. **MinIO self-host** на том же сервере — ок? (альтернатива: внешний S3, например Selectel/Timeweb).
5. **GitHub Actions vs ручной деплой** на старте: рекомендую сразу Actions (бесплатно для приватного репо в разумных лимитах).
