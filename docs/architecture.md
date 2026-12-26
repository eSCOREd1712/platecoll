# Архитектура — Портал коллекционеров автомобильных номеров (platecoll)

> Статус: черновик v1 (на подтверждении)
> Дата: 2026-12-26
> Основание: `tz/01-portal-mvp.md`
> База: каркас VibeSetup UI (Nest.js + Nuxt 3 SSR + PostgreSQL + S3)

## 1. Общая схема

```
                        Internet
                           │
                    ┌──────▼──────┐
                    │  nginx-proxy │  (общий reverse-proxy + acme-companion,
                    │  + TLS/LE    │   VIRTUAL_HOST=platecoll.ru)
                    └──────┬──────┘
                    ┌──────▼──────┐
                    │  edge-nginx  │  (docker/nginx, blue-green upstream)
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

- Схема деплоя и blue-green слоты наследуются из каркаса без изменений (edge-nginx, `deploy_0downtime.sh`, healthcheck `/api/health`, rollback).
- Общий PostgreSQL и MinIO — как в каркасе (вне слотов), слоты подключаются по alias.
- Нагрузка 100–500 пользователей/мин — скромная; вертикального масштаба одного VDS + кэшей достаточно (см. §8).

## 2. Модули backend (Nest, порт 3001)

| Модуль | Назначение | Ключевые компоненты |
|---|---|---|
| `catalog` | Справочник: страны, периоды, типы, категории типов, доп. атрибуты, фото-эталон | `entities/`, `catalog.service.ts`, `catalog.controller.ts` (публичное чтение), `catalog-admin.controller.ts` (admin) |
| `import` | Парсер-импорт worldlicenseplates/francoplaque/avtonomer | `import.service.ts` (фоновая задача), `import-jobs` (состояние в БД), `sources/*.ts` (по источнику адаптер); источники — управляемый админом список, первичное наполнение + ручные запуски, «проверить ресурс» = dry-run, без авто-отслеживания |
| `collections` | Экземпляры пользователей, фото (1–2), статусы, уникальность | `collection-instance.entity.ts`, `collections.service.ts` |
| `listings` | Объявления «продам» (цена RUB) + конверсия USD/EUR | `cbr.service.ts` (курс ЦБ + кэш), `settings.service.ts` (ручной курс и % админа) |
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
    COUNTRY ||--o{ PLATE_TYPE : has
    PERIOD ||--o{ PLATE_TYPE : has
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

Сущности (TypeORM, миграции для prod):

- **Country** — `id, slug*, name_ru, name_en, code (ISO-2), flag_file_id, sort`. Уник. `slug`.
- **Period** — `id, country_id*, from_year, to_year, title_ru, title_en`. Напр. «1932–1936».
- **TypeCategory** — `id, slug*, name_ru, name_en, is_system` (системные: гражданский/дипломатический/военный/полиция; админ добавляет свои).
- **PlateType** — `id, country_id*, period_id*, type_category_id*, form (rect|square|other, nullable), region (nullable string → в v2 словарь), rarity (0–10), rarity_manual (bool), attrs_jsonb (расширяемые атрибуты по аналитике), эталон_file_id, slug*`.
- **CollectionInstance** — `id, user_id*, plate_type_id*, number (varchar 32), status (in_collection|want|for_exchange|for_sale)*, price_rub (nullable, только для for_sale), comment, created_at, updated_at`. Частичный unique-индекс: `(plate_type_id, number)` где `status='in_collection'` — уникальность автоматической модерации.
- **InstancePhoto** — `id, instance_id*, file_id*, sort` (валидация 1–2 на сервисном уровне).
- **Message** — `id, from_user_id*, to_user_id*, body, plate_type_id (nullable, контекст), instance_id (nullable), read_at, created_at`.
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
| GET | `/api/catalog/countries/:slug` | публично | страна + периоды |
| GET | `/api/catalog/types` | публично | фильтры: country, period, category, form, region, rarity, q; пагинация |
| GET | `/api/catalog/types/:slug` | публично | тип + атрибуты + фото-эталон + витрина (агрегаты/списки по статусам) |
| POST/PATCH/DELETE | `/api/catalog/...` | admin | CRUD стран/периодов/типов/категорий |
| POST | `/api/catalog/types/:id/rarity` | admin | ручная редкость (rarity_manual=true) |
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

Витрина (`/api/catalog/types/:slug`) отдаёт агрегаты одним запросом: `{type, showcase: {ownersCount, owners[], want[], sale[]}}` — без N+1.

## 5. Ключевые механизмы

### 5.1 Импорт-парсер
- Режимы: первичное наполнение (парсинг и копирование референсов на старте) + ручные запуски по запросу админа; авто-отслеживания изменений ресурсов-референсов нет.
- Источники — управляемый админом список `import_sources` (добавить/отключить).
- **«Проверить ресурс»** — dry-run: доступность + отчёт (страницы, новые/изменённые записи, ошибки) без записи в БД; применение — отдельный запуск с `mode=apply`.
- Админ запускает джобу (source, scope: страна/всё) → `ImportJob(queued)` → фоновая обработка (в MVP — очередь в памяти процесса + `@nestjs/schedule`; BullMQ/Redis не нужен при такой частоте).
- Адаптеры источников: `worldlicenseplates.ts` (обход страниц стран, извлечение периодов/типов/фото), `francoplaque.ts` (Европа), `avtonomer.ts` (советские, доп. поля).
- Идемпотентность: upsert по натуральному ключу `(country, period, type_title)`; фото скачиваются в S3, дедуп по контрольной сумме; повторный запуск обновляет, не дублирует.
- Темп: задержка между запросами ~1–2 с, таймауты, обработка ошибок страницы не роняет джобу (ошибки копятся в `stats_jsonb`).
- Результат: записи каталога + `Translation`-задачи на авто-перевод en.

### 5.2 Редкость
- Формула авто-расчёта (базовая, уточняется на реализации): `rarity = clamp(10 - floor(log2(owners+1)*2), 0, 10)` — 0 владельцев → 10, рост владельцев снижает балл; точные пороги — в конфиге.
- Триггеры пересчёта: изменение статусов/удаление экземпляров (асинхронно, post-processing) + ночной полный пересчёт (cron 03:00).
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

### 5.5 Модерация и безопасность
- Автомодерация: уникальность «в коллекции» (уник. индекс), валидации форматов (номер ≤32 симв.), rate-limit на auth/feedback (`@nestjs/throttler`).
- Публичные данные профиля: ник/аватар/about/коллекции/объявления; email не публикуется.
- Переписка — только между пользователями; контент сообщений не индексируется.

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
- GitHub Actions: на push в `master` → build 2 образов (frontend/backend) → push в GHCR → deploy-джоб по SSH: `docker/deploy_0downtime.sh --pull` (адаптация скрипта каркаса: GHCR вместо GitLab Registry, IMAGE_SHA-схема сохраняется).
- Ручной деплой с машины: `deploy_local.sh` (адаптация: GHCR + SSH-профиль нового сервера).
- Telegram-нотификации деплоя — как в каркасе (опция).

### 7.3 Внешние сервисы
- SMTP: `sm48.hosting.reg.ru` (reg.ru), порт/креды — у пользователя; From: `noreply@platecoll.ru`.
- Курс ЦБ: официальный API ЦБ РФ (бесплатный, без ключа).
- Перевод: LibreTranslate self-host (тот же сервер, без внешних ключей) — предпочтительно; альтернатива — внешний API. **Требует подтверждения** (см. открытые вопросы).
- S3: MinIO в compose на том же сервере (бакет `platecoll`), public-доступ на чтение фото через presigned/публичный bucket-policy.

## 8. Нагрузка и ёмкость (100–500 польз./мин)

- Это ~2–8 rps — ничтожная нагрузка для связки Nuxt SSR + Nest + PostgreSQL на одном VDS (4 vCPU / 8 GB достаточно с запасом).
- Уровни экономии: SWR-кэш витрин (основная доля запросов — чтение каталога), пул соединений PG (10–20), кэш курса ЦБ в памяти.
- Рост: первая точка масштабирования — вынос MinIO; вторая — Redis для кэшей; обе — за пределами MVP.

## 9. Ограничения и риски (архитектурные)

- Парсер сторонних сайтов: структура страниц может меняться → адаптеры изолированы, джоба не роняет каталог; юр. вопрос контента — из ТЗ.
- Автоперевод: качество и лимиты → кэш + ручная правка.
- SQLite (dev) не поддерживает частичный unique-индекс так же, как PG → логика уникальности дублируется на сервисном уровне (проверка перед вставкой).
- WebSocket для сообщений не заводим (polling достаточен при такой нагрузке) — пересмотр при переходе к сделкам (v2).

## 10. Открытые вопросы (архитектура)

1. **Переводчик**: LibreTranslate self-host (без внешних ключей, качество среднее) vs внешний API (Google/DeepL/Yandex — качество выше, лимиты/оплата)? Рекомендую начать с self-host, заменить при необходимости.
2. **Формула редкости**: базовая `10 - floor(log2(owners+1)*2)` — устроит? (или задать таблицу порогов: 1 владелец → 10, 2–3 → 9, и т.д.)
3. ~~Курс «+10%»~~ — решено 2026-12-26: эффективный курс = курс ЦБ × (1 + %/100), дефолт 10%; админ может задать курс вручную и/или изменить процент (таблица `app_settings`).
4. **MinIO self-host** на том же сервере — ок? (альтернатива: внешний S3, например Selectel/Timeweb).
5. **GitHub Actions vs ручной деплой** на старте: рекомендую сразу Actions (бесплатно для приватного репо в разумных лимитах).
