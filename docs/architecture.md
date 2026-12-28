# Архитектура — Портал коллекционеров автомобильных номеров (platecoll)

> Статус: актуализирован по коду (v3)
> Дата: 2026-12-28 (финальная актуализация под пять коммитов: titleCase стран/городов/регионов e6e0b7d; бэклог задач — task_backlog + /api/admin/backlog + /admin/backlog 2efe899; полное admin-редактирование — периоды с очисткой полей, regionEn, смена категории, годы, описания EN+RU, inline-правка RU в /admin/i18n a4b0e58; запрет самоудаления юзера 83bb6c2; анти-FOUC тёмной темы inline-скриптом 8c06238; e2e полный набор — 118 passed cfcbd5f. Ранее — правки UI/данных после 9454402: перестройка каталога «Континент → Страна → (Города/регионы) → Типы» 3223ead; RU-локализация данных + lang=ru в i18n-DTO 323f545/11ca9db; фото-skip импорт + манифест 527abc1; Wikipedia-адаптер 6cc9aa0; сброс пароля админом + force-password a5e36bb; модалки юзеров / смена email 3559e11; главная/шапка 6f4b8bf, DevTools off 4423615; задачи 03–12, 19, 20)
> Задачи: done — 01–13, 15, 17–20; 14 — локальная часть готова, деплой ждёт только команду пуша GitHub (DNS/SSH/SMTP выполнены); 21 — WLP+Wikipedia импорт выполнен (580 стран / 4136 типов, манифест фото-URL), MinIO/фото — пенд; 22, 23 — в очереди; 16 (мониторинг) — в очереди
> Основание: `tz/01-portal-mvp.md`; база — каркас Platecoll (Nest.js + Nuxt 3 SSR + PostgreSQL + S3)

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

- Схема деплоя и blue-green слоты наследуются из каркаса (edge-nginx, `deploy_0downtime.sh`, healthcheck `/api/health`, rollback); общий PostgreSQL и MinIO — как в каркасе (вне слотов), слоты подключаются по alias.
- **edge-nginx = балансировщик (LB):** единый `upstream` блок с обеими парами слотов (frontend+backend), `least_conn`, `proxy_next_upstream error timeout http_502/503`, пассивные healthchecks (`max_fails=3 fail_timeout=30s`) на `/api/health` и `/`; деплой — не перезапись upstream-файла, а сдвиг весов (active weight=100, standby weight=0 → плавный перевод, откат = обратные веса). Active/standby состояние — в `docker/.active-slot`, веса генерируются деплой-скриптом (см. architecture-review п.2–3).
- Нагрузка 100–500 пользователей/мин — скромная; вертикального масштаба одного VDS + кэшей достаточно (см. §8).

## 2. Модули backend (Nest, порт 3001)

| Модуль | Назначение | Ключевые компоненты |
|---|---|---|
| `catalog` | Справочник: страны, периоды, типы, категории типов, группы стран, определения атрибутов, фото-эталон. **Реализован (задача 03)** | `entities/`, `catalog.service.ts` (публичное чтение, витрина без N+1), `catalog.controller.ts`, `catalog-admin.controller.ts` + `catalog-admin.service.ts` (admin CRUD под JwtAuthGuard+AdminGuard, мутации в audit_log), `type-filters.ts` (сборка фильтров списка типов), `slug.util.ts` (транслит-slug), `bulk.util.ts` + `dto/bulk.dto.ts` (admin bulk-операции: батч ≤500, валидация элементов — задача 20, §5.7). Иерархия «Континент → Страна → (Города/регионы) → Типы» (3223ead): `continent-meta.ts` — GET /api/catalog/continents, фильтр ?continent= у /countries, regions из plate_type.region у /countries/:slug |
| `import` | Парсер-импорт worldlicenseplates (полный) + avtonomer/francoplaque (заготовки) | **Реализован (задача 04)**: `import-admin.controller.ts` (CRUD источников + запуск/статусы джоб, JwtAuthGuard+AdminGuard, audit_log), `import-source.service.ts` (источники + SSRF-whitelist хостов), `import-job.service.ts` (claim/heartbeat/восстановление), `import-runner.service.ts` (единственный воркер слота), `import-apply.service.ts` (upsert в каталог), `safe-fetch.ts` (SSRF-guard), `wlp-parser.ts` + `adapters/*` (+ `wikipedia.adapter.ts`/`wikipedia-parser.ts` — задача 21: категория «Vehicle registration plates by country» (~240 страниц, API categorymembers) + страницы стран, cross-check/upsert по slug, sourceRef `wikipedia:<page>#<section>`); фото при apply — env `IMPORT_PHOTO_MODE auto|skip|s3` (527abc1): без MinIO фото не скачиваются, URL копятся в манифест `data/photo-availability.json`; «проверить ресурс» = dry-run, без авто-отслеживания |
| `collections` | Личные коллекции: CRUD экземпляров (owner-only), публичные агрегаты, фото 1–2, аудит. **Реализован (задача 05)** | `collections.controller.ts` (JwtAuthGuard, `@Public` только на GET), `collections.service.ts`, `dto/instance.dto.ts`, `entities/collection-instance.entity.ts`, `entities/instance-photo.entity.ts` |
| `listings` | Курсы валют + объявления «продам» (сущности listing НЕТ: статус + `priceRub` на CollectionInstance). **Реализован (задача 06)** | `cbr.service.ts` (курс ЦБ cbr-xml-daily.ru + кэш 24ч в app_settings + fallback), `settings.service.ts` (ручной курс и % админа), `rates.service.ts` (эффективный курс + roundUp2), `rates-public.controller.ts` (публичный GET /api/rates/current), `admin-settings.controller.ts` (GET/PUT /api/admin/settings/rates) |
| `messages` | Внутренние сообщения пользователь↔пользователь. **Реализован (задача 08)** | `messages.controller.ts` (JwtAuthGuard на всех маршрутах; отправка — ThrottleGuard 10/мин), `messages.service.ts` (права участников, прочтение при открытии thread), `entities/message.entity.ts`; WebSocket не требуется (polling/refresh) |
| `feedback` | Форма обратной связи (авторизованные). **Реализован (задача 08)** | `feedback.controller.ts` (POST — user с троттлером 5/мин; GET/PATCH — admin JwtAuthGuard+AdminGuard; alias `/api/admin/feedback*` через двойной префикс контроллера), `feedback.service.ts` (запись БД status=new + письмо админу через MailerService; сбой почты не откатывает запись), `dto/feedback.dto.ts` (body ≤4000) |
| `rarity` | Автопересчёт редкости 0–10 + override админа. **Реализован (задача 09)** | `rarity.module.ts`, `rarity.service.ts` (формула из `RARITY_CONFIG`; триггер `scheduleRecount` из collections + ночной `fullRecount` 03:00; см. §5.2) |
| `mailer` | SMTP `sm48.hosting.reg.ru`. **Реализован (задача 07)** | `mailer.service.ts` (nodemailer; env SMTP_HOST/PORT/USER/PASS, MAIL_FROM noreply@platecoll.ru; MAIL_TRANSPORT=console|smtp), `templates.ts` (активация RU/EN + passwordReset). Console-режим (dev/test/e2e без SMTP): письмо JSON в `data/outbox/*.json` + строка в `data/mail.log` |
| `i18n-content` | Автоперевод контента справочника (ru→en). **Реализован (задача 10)** | `translation.service.ts` (очередь setImmediate как rarity; дедуп `entity:id:field`; manual не перетирается auto), `translation.provider.ts` (интерфейс `TranslationProvider` + `LibreTranslateProvider`; env `LIBRETRANSLATE_URL`, без env — disabled с логом), GET `/api/i18n/content` (публичное пакетное чтение, карта «entity:id:field»), admin PUT `/api/i18n/content` (JwtAuthGuard+AdminGuard); хуки создания записей в catalog-admin + import-apply; таблица `translation` (миграция задачи 02) |
| `backlog` | Бэклог задач админки (пожелания/идеи пользователя). **Реализован (2efe899)** | `backlog.controller.ts` (GET список новые первыми, POST `{title ≤2000}` → 201, PATCH `:id` `{status:'done'\|'open'}` переключение, DELETE `:id` — всё под JwtAuthGuard+AdminGuard), `backlog.service.ts` (мутации → audit_log create/update/delete), `dto/backlog.dto.ts` (@IsIn status, @MaxLength 2000), `entities/task-backlog.entity.ts` (таблица `task_backlog`; миграция `AddTaskBacklog` — диалект-агностик, CHECK статуса в DDL); страница `/admin/backlog` + пункт меню «Бэклог»; unit `test/units/backlog.spec.ts` + e2e `e2e/tests/backlog.spec.ts` |
| `users`, `auth` | Каркасные login/me + **регистрация с подтверждением email (задача 07)**: User расширен (email, emailVerified, avatarFileId, about), токен активации 24ч одноразовый (`email_activation`), вход неактивированного → 403, resend throttled, in-memory троттлер 5/мин (IP+email/login, ThrottleGuard; login — отдельный бакет 5/мин/IP через `@ThrottleIpOnly`, задача 19), публичный профиль GET /api/users/:id без email; **задача 19**: нейтральные ответы register/resend (анти-enumeration), атомарная активация, политика JWT_SECRET в prod | `auth.service.ts` (register/activate/resendActivation), `throttle.ts`, `dto/register.dto.ts`, `env.ts` (`assertJwtSecretPolicy`); `files` — владение и лимиты загрузки (задача 19, §5.6); **сброс пароля админом** (a5e36bb): tokenVersion+mustChangePassword в User/JWT, POST /users/:id/reset-password, флоу force-password — §5.6; `health` — без изменений |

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

- **Country** — `id, slug*, name_ru, name_en (nameRu заполнены у всех 580 стран — scripts/fill-country-names-ru.mjs, 323f545), code (ISO-2), flag_file_id, sort, continent (фильтруемая колонка — иерархия каталога; заполнен у ВСЕХ 580 стран бэкфиллом scripts/fill-continents.mjs: af 92 / am 277 / as 64 / eu 87 / oc 42 / general('other') 18, NULL=0; WLP-импорт проставляет континент сам), status (current/former/territory), parent_country_id (nullable — дочерние территории)`. Уник. `slug`. Решения 2026-12-26 (пользователь/оркестратор): continent и status — колонками; дочерние сущности — отдельные Country с parent; группы стран — M:N-таблицы.
- **CountryGroup / CountryGroupMember** — реестр групп («СНГ», «ЕС», …) и членство; привязка определений атрибутов к группам.
- **Period** — `id, country_id*, from_year, to_year, title_ru, title_en`. Напр. «1932–1936».
- **TypeCategory** — `id, slug*, name_ru, name_en, is_system` (системные: гражданский/дипломатический/военный/полиция; админ добавляет свои).
- **PlateType** — `id, period_id*, type_category_id*, form (rect|square|other, nullable), region (nullable string → в v2 словарь), rarity (0–10, NULL до первого авто-пересчёта — «не оценён»; решение 2026-12-26), rarity_manual (bool), attrs_jsonb (расширяемые атрибуты по аналитике), reference_file_id (фото-эталон — FK на `file`, в коде `referenceFileId`), slug*, source_ref (источник+страница+якорь, для upsert), imported_at, edited_fields (список полей, правленных вручную)`. Страна наследуется от периода (`country_id` дублированием не хранится — см. architecture-review п.4); фильтрация по стране — через join с Period. Поля «название» у PlateType НЕТ намеренно (решение пользователя: названия типов не переводятся; переводы описаний — задача 10).
- **PlateTypeAttributeDef** — реестр определений расширяемых атрибутов (таблица, решение пользователя 2026-12-26): ключ, название ru/en, тип значения, обязательность по группе стран (`country_group_id`), порядок отображения; админ расширяет через UI.
- **CollectionInstance** — `id, user_id*, plate_type_id*, number (varchar 32), status (in_collection|want|for_exchange|for_sale)*, price_rub (nullable), comment, created_at, updated_at`. CHECK в миграции: `CK_ci_status` (статус из набора), `CK_ci_price_only_for_sale` (цена ≠ NULL только при for_sale), `CK_ci_price_positive` (> 0). Частичный unique-индекс `UQ_collection_instance_in_collection_number` `(plate_type_id, number)` где `status='in_collection'` — backstop гонки после сервисной проверки (23505→409); битый FK (23503) → 400. В PG numeric→string конвертится трансформером entity.
- **InstancePhoto** — `id, instance_id*, file_id*, sort` (валидация 1–2 на сервисном уровне). Фото — привязка существующих `file.id` (загруженных в хранилище, `inStorage=true`); FK `file_id` без cascade — при удалении экземпляра сервис сначала удаляет его фото.
- **Message** — `id, from_user_id* (всегда из JWT, клиентом не передаётся), to_user_id*, body, plate_type_id (nullable, контекст), instance_id (nullable), read_at, created_at`. Чтение/создание — только участники переписки (см. architecture-review п.9). Nullable-контекст — БЕЗ FK (софт-ссылки: контекст-объект может быть удалён; решение дуальной проверки 2026-12-26).
- **FeedbackMessage** — `id, user_id*, body, status (new|done), emailed_at, created_at`.
- **EmailActivation** — `id, user_id*, token*, expires_at, used_at`.
- **Translation** — `id, entity (country|plate_type|...), entity_id, field, lang (en|ru), value, source (auto|manual)` — заполняется авто-переводом, админ может править (source=manual). lang=ru — RU-локализация данных (323f545): RU-описания типов с EN-исходника (2208 записей source=manual).
- **TaskBacklog** (`task_backlog`) — `id, title (varchar ≤2000), status (open|done, default open; CHECK в DDL миграции AddTaskBacklog), created_at` + индекс по status — бэклог задач админки (2efe899); CRUD — /api/admin/backlog.
- **AppSettings** — `key (pk), value, updated_by, updated_at` — настройки валюты: `rate_usd_manual`, `rate_eur_manual` (override автокурса; значение null/негатив/мусор → строка удаляется = автокурс ЦБ), `rate_margin_percent` (дефолт 10). Ручной курс приоритетнее ЦБ; % применяется всегда; меняется в админке без перезапуска. Тот же механизм — кэш курсов ЦБ: `rate_usd_cbr`, `rate_eur_cbr`, `rate_cbr_updated_at` (TTL 24ч).
- **ImportJob** — `id, source_id*, params_jsonb, mode (dry_run|apply), status (queued|running|done|failed), stats_jsonb, created_by, created_at, finished_at, heartbeat_at (последний heartbeat воркера; для детекта осиротевших running-джоб при старте слота)`.
- **ImportSource** — `id, name, url, adapter (worldlicenseplates|francoplaque|avtonomer|fixture), enabled, last_check_at, last_import_at, notes` — управляемый админом список референсов (добавить/отключить); авто-отслеживание изменений источников не ведётся. `fixture` — локальный HTML без HTTP (детерминированная проверка AC-11).

Наследуется из каркаса: `User` (+ поля `email_verified`, `avatar_file_id`, `about`, + `token_version`/`must_change_password` — миграция AddUserPasswordFlow, a5e36bb), `File`.

## 4. API (поверх существующих auth/users/files/health)

| Метод | Endpoint | Доступ | Назначение |
|---|---|---|---|
| GET | `/api/catalog/continents` | публично | континенты со счётчиками `{code, nameRu, nameEn, countriesCount, typesCount}` × 6 (af/am/as/eu/oc + other для general/NULL; WLP 'am' = обе Америки) — сетка главной и первой страницы /catalog (3223ead) |
| GET | `/api/catalog/countries` | публично | список стран (+счётчики типов); `?continent=` фильтр ('other'/general → IS NULL/''/general; неизвестный код → 400; 3223ead) |
| GET | `/api/catalog/countries/:slug` | публично | страна + её периоды + `regions [{region, typesCount}]` — города/регионы из plate_type.region (группировка где region NOT NULL; фронтовые плитки → ?region=X) |
| GET | `/api/catalog/periods/:id` | публично | период + его типы (маршрут SSR-страницы периода) |
| GET | `/api/catalog/types` | публично | фильтры: country (slug или id), period, category (slug или id), form, region, rarityMin/rarityMax, q; пагинация (limit/offset) → `{items, total}` |
| GET | `/api/catalog/types/:slug` | публично | тип + категория + период + страна + фото-эталон (`referenceFile`) + витрина (агрегаты/списки по статусам) |
| POST/PATCH/DELETE | `/api/catalog/countries[/:id]`, `/periods[/:id]`, `/types[/:id]`, `/categories[/:id]`, `/country-groups[/:id]` (+ `/country-groups/:id/members`), `/attribute-defs[/:id]` | admin (JwtAuthGuard+AdminGuard) | CRUD справочника; мутации пишутся в audit_log |
| GET | `/api/catalog/categories` | публично (решение оркестратора задачи 12) | список категорий `{id, slug, nameRu, nameEn}` — UI-фильтры витрины и админ-каталог; дубль в CatalogAdminController убран (раньше читался только под AdminGuard — заметка чекера задачи 03) |
| GET | `/api/catalog/country-groups[/:id]`, `/attribute-defs[/:id]` | admin (JwtAuthGuard+AdminGuard) | чтение справочников для админ-UI |
| POST | `/api/catalog/types/:id/rarity` | admin (JwtAuthGuard+AdminGuard) | ручная редкость (rarity_manual=true) |
| POST | `/api/catalog/types/rarity/bulk` | admin (JwtAuthGuard+AdminGuard) | bulk ручная редкость (задача 20): `{items (1–500), override?}`; override=true по умолчанию → rarity+rarity_manual=true, override=false → только снять флаг; ответ `{updated, notFound}`; проблемный элемент → 400 списком problems (батч целиком); аудит — одна запись на батч (§5.7) |
| DELETE | `/api/catalog/types/bulk` | admin (JwtAuthGuard+AdminGuard) | bulk удаление (задача 20): `{ids (1–500)}`; занятыми экземплярами → 409 `{blocked, deleted, notFound}` (свободные удаляются в той же транзакции); успех → `{deleted, notFound}` (§5.7) |
| GET/POST/PATCH/DELETE | `/api/import/sources[/:id]` | admin (JwtAuthGuard+AdminGuard) | CRUD источников: добавить/правка/вкл-выкл референса (валидация URL: http(s), не IP-литерал); мутации → audit_log |
| POST | `/api/import/jobs` | admin | запуск импорта (source_id, scope, mode=dry_run\|apply) → **202** (выполнение асинхронное воркером слота) |
| GET | `/api/import/jobs[/:id]` | admin | статус/статистика джобы (список с limit≤200) |
| POST | `/api/collections/instances` | user (JwtAuthGuard) | создать экземпляр (фото 1–2, статус из набора, правила цены, дубликат → 409) |
| PATCH/DELETE | `/api/collections/instances/:id` | owner (JwtAuthGuard, чужое → 403) | правка/удаление; мутации → audit_log |
| GET | `/api/collections?userId=` | публично (@Public) | агрегаты по 4 статусам + total + список с photoFileIds |
| POST | `/api/auth/register` | публично (5/мин) | регистрация: email+пароль → user (emailVerified=false) + токен активации 24ч + письмо RU/EN; пароль 8–72 симв. (граница bcrypt); занятый email/login — включая гонку параллельных вставок (UNIQUE-констрейнт pg 23505 → ConflictException в createRegistered, раньше 500) — нейтральный 201 как при успехе: без дубликата и письма, причина в лог (задача 19) |
| GET | `/api/auth/activate/:token` | публично | активация email — атомарный условный UPDATE `usedAt IS NULL AND expiresAt > now` (задача 19); повтор → 409, просрочен → 410, неизвестен → 404 |
| POST | `/api/auth/resend-activation` | публично (5/мин) | повторная отправка письма активации; неизвестный/подтверждённый email → нейтральный 200 как при отправке (письмо не слать, причина в лог — задача 19) |
| GET | `/api/users/:id` | публично | профиль: ник, аватар, about — БЕЗ email (счётчики коллекций — позже) |
| POST | `/api/users/:id/reset-password` | admin (JwtAuthGuard+AdminGuard) | сброс пароля БЕЗ тела (a5e36bb): backend сам генерит временный пароль и шлёт НА EMAIL юзера — письмо уходит ДО смены хеша (при сбое SMTP пароль не тронут); mustChangePassword=true + tokenVersion++ (все сессии разлогинены); нет email → 400; аудит update_user_password_reset |
| POST | `/api/messages` | user (JwtAuthGuard, 10/мин) | отправка `{toUserId, body ≤2000, plateTypeId?, instanceId?}`; `from` только из JWT (поля в DTO нет — подмена невозможна); себе → 400, получатель не найден → 404; контекст — софт-ссылки без FK |
| GET | `/api/messages/incoming\|outgoing` | user | входящие/отправленные, новые первыми; пагинация limit (≤100, дефолт 20)/offset → `{items,total}` |
| GET | `/api/messages/unread-count` | user | `{unread}` — число непрочитанных входящих |
| GET | `/api/messages/thread/:userId` | участники переписки | оба направления, старые первыми; пустая/чужая переписка → 403, неизвестный пользователь → 404; входящие помечаются прочитанными при чтении (`read_at`) |
| POST | `/api/feedback` | user (JwtAuthGuard, 5/мин) | обращение body ≤4000: запись БД (status=new) + письмо админу (env ADMIN_EMAIL или первый admin с email); сбой почты не откатывает запись (`emailedAt` остаётся null) |
| GET | `/api/feedback` (+ alias `/api/admin/feedback`) | admin (JwtAuthGuard+AdminGuard) | список обращений, пагинация, новые первыми |
| PATCH | `/api/feedback/:id` | admin | `{status:'done'}` (идемпотентно), мутация → audit_log |
| GET | `/api/rates/current` | публично | эффективные курсы `{usd, eur, updatedAt, marginPercent}` (null — курс недоступен) |
| GET/PUT | `/api/admin/settings/rates` | admin (JwtAuthGuard+AdminGuard) | чтение настроек+эффективных курсов / правка ручного курса и % (DTO camelCase: rateUsdManual/rateEurManual/rateMarginPercent; null = сброс override → строка удаляется); мутация → audit_log |
| GET | `/api/i18n/content?entity=&lang=[&ids]` | публично (@Public) | пакетная карта переводов `{lang, count, translations}`, ключи «entity:entityId:field»; lang `en`(default)\|`ru` (ru — RU-переводы контента с EN-источником, напр. описания типов; 323f545); ids ≤500 через запятую, битое значение → 400; нет перевода → нет ключа (RU-fallback на фронте) (задача 10) |
| PUT | `/api/i18n/content` | admin (JwtAuthGuard+AdminGuard) | ручная правка перевода: upsert source='manual' (`{entity, entityId, field, value ≤2000}`; entity — из белого списка country\|period\|plate_type\|type_category); автоперевод manual не перетирает; `lang` опционален (default en; 'ru' — пилот массовых RU-описаний) (задача 10) |
| GET/POST/PATCH/DELETE | `/api/admin/backlog[/:id]` | admin (JwtAuthGuard+AdminGuard) | бэклог задач (2efe899): GET — список, новые первыми; POST `{title ≤2000}` → 201; PATCH `{status:'done'\|'open'}` — переключение; DELETE — удаление; мутации → audit_log |
| GET | `/api/audit` | admin (JwtAuthGuard+AdminGuard) | список audit_log (задача 12): `{items, total}`, новые первыми, limit≤200/offset; поля кто (`actorId`+резолв `actorLogin` одним IN-запросом)/что (`action`+`entity`+`entityId`+`detailsJsonb`)/когда (`createdAt`) |
| GET | `/api/files/:id/meta` | JwtAuthGuard (владелец или admin) | метаданные файла по id `{id, fileKey, contentType}` (задача 12): резолв fileId→fileKey для отрисовки аватара/фото экземпляра через /files/stream; чужой файл (userId чужой, не admin) → 403. **Осознанное ограничение (фикс дуальной проверки 12):** сирота (`userId=null`, напр. прямые insert-записи e2e/CLI) доступен ЛЮБОМУ аутентифицированному — ключ S3 не секрет, стрим всё равно под JWT; закрывать только если у файлов когда-либо появится секретеный контент |

Витрина (`/api/catalog/types/:slug`, CatalogService.getType — не дублируется в collections) отдаёт агрегаты одним запросом: `{type, category, period, country, referenceFile, showcase: {ownersCount, owners[], want[], sale[]}}` — без N+1. Статусы маппятся из единого набора `in_collection/want/for_exchange/for_sale`: `in_collection` → owners (дедуп по пользователю), `want` → want, `for_sale` → sale. Публичные агрегаты пользователя (`GET /api/collections?userId=`) — батчами без N+1 (instances + photos одним `IN`; задача 12: + инфо о типе — типы → категории/периоды → страны тремя IN-запросами через manager, поле `item.type {id, slug, region, rarity, category, country}` или null для удалённого типа).

Создание юзера админом (POST /api/users, задача 12 — решение оркестратора): **email обязателен** (`CreateUserDto` `@IsEmail`, фикс задачи 07: юзер без email обходил проверку активации; форма в админке требует email — d5cac44); при создании отправляется письмо активации тем же механизмом, что и register (`AuthService.issueAndSendActivation` — теперь публичный, принимает `Pick<UserEntity,'id'|'email'>`); `emailVerified` остаётся false до клика по ссылке; сбой почты не откатывает создание (warn в лог, повтор через POST /auth/resend-activation). Цикл модулей Users↔Auth закрыт forwardRef (UsersController использует AuthService). Мутации пользователей аудитируются (фикс дуальной проверки 12): POST/PATCH/DELETE `/api/users` → audit_log `create_user`/`update_user`/`delete_user` (actorId — инициатор), сброс пароля — `update_user_password_reset`, ручная правка перевода PUT `/api/i18n/content` → `update`/`translation`. Смена email админом (3559e11): PATCH `/api/users/:id` с новым email → повторное activation-письмо юзеру (при сбое почты warn в лог, мутация не откатывается); запрет самоудаления (83bb6c2): DELETE `/api/users/:id` при target==caller → 400 «Нельзя удалить собственную учётную запись» — отказ ДО удаления и до audit-записи (иначе админ лишается доступа к админке); в админке кнопка на своей строке уже была скрыта («(вы)»); модалки пользователей (правка/сброс пароля/удаление) — см. docs/admin-sections.md.

Поиск `q` в списке типов (`GET /api/catalog/types`): регистронезависимый contains по **slug и region** (`LOWER(...) LIKE LOWER(...)` с `%q%` — портируемо между SQLite и PostgreSQL; ILIKE не используется, его нет в SQLite). Сборка условий — `type-filters.ts`.

Модуль `files` используется каталогом только через `referenceFileId` на PlateType (FK → `file`): эталонное фото типа отдаётся как `referenceFile {id, fileKey}`; отдельной привязки файлов через API каталога нет (DTO принимают `referenceFileId`). Задача 19: `POST /api/files` — лимит 10 МБ + MIME-whitelist; `DELETE /api/files` и `update-meta` — только admin или владелец файла (§5.6).

Покрытие задачи 08: unit `apps/backend/test/units/messages.spec.ts` (28 тестов: права, лимиты 2000/4000, троттлер 10 и 5/мин, письмо админу) и e2e-спеки `e2e/tests/messages.spec.ts` / `e2e/tests/feedback.spec.ts` (переписка, права, подмена `from`, лимиты тела; дубль письма админу в outbox).

## 5. Ключевые механизмы

### 5.1 Импорт-парсер
- Режимы: ручные запуски по запросу админа (первичное наполнение или перепроверка); авто-отслеживания изменений ресурсов-референсов нет.
- Источники — управляемый админом список `import_sources` (добавить/отключить; `enabled=false` — запуск запрещён, 400).
- **«Проверить ресурс»** — dry-run: отчёт без записи (pagesFetched, страны, типов всего, new/existingRecords по `sourceRef`, найденные фото, ошибки); фото при dry-run даже не скачиваются; применение — отдельный запуск с `mode=apply` (по умолчанию dry_run).
- Запуск: POST `/api/import/jobs` → 202 → `ImportJob(queued)`; единственный воркер слота (`ImportRunnerService`) поллит очередь каждые 2с, claim — условный `UPDATE ... WHERE status='queued'` (атомарно на SQLite и PG), во время выполнения heartbeat каждые 10с; BullMQ/Redis не нужны при такой частоте.
- Адаптеры (реестр в `ImportRunnerService`): **worldlicenseplates — полный** (`idx.html` алфавитный указатель → страницы стран `world/<CON>_XXX.html`/`usa/*` → секции h2/h3 с якорями = типы; годы-эвристика: первый год 19xx/20xx в тексте секции, после «until» — иначе открытый период; фото `../jpglps/*.jpg`; секции маппятся в системные категории civil/diplomatic/military/police; scope запуска — код континента или имя страницы); **avtonomer и francoplaque — заглушки** (сеть не трогают, пустой результат + note в отчёте; наполнение — ручное); **fixture** — локальный HTML-файл без HTTP (`file://` URL или абсолютный путь, через wlp-parser; детерминированная проверка AC-11, только для тестов/e2e). Реестр — `IMPORT_ADAPTERS` (`worldlicenseplates|francoplaque|avtonomer|fixture|wikipedia`; 'custom' удалён — адаптера нет; wikipedia добавлен задачей 21 — кросс-чек стран/систем по категориям и страницам Wikipedia, upsert по slug).
- Идемпотентность (upsert): страна — по slug(nameEn) (занятый slug → суффикс; фикс задачи 12 в `import-apply.upsertCountry`: новая страна на пустой БД получала базовый slug, раньше цикл начинался с attempt=2 и всегда навешивался суффикс '-2' — противоречие этому правилу и нестабильные e2e импорта), период — по `(countryId, fromYear, toYear)` (NULL-эквивалентность через IsNull), тип — по `source_ref` (`<pageUrl>#<anchor>`); повторный запуск обновляет, не дублирует. Фото — в S3 с ключом `import/<sha256>.<ext>` (dedup по содержимому; гонка загрузок обработана переиспользованием существующего file). Режим фото apply — env `IMPORT_PHOTO_MODE` (auto|skip|s3, default auto; явный env перекрывает конфиг джобы): skip/s3 без настроенного MinIO — фото НЕ скачиваются, каждый доступный URL пишется в манифест `data/photo-availability.json` (entries typeRef→photoUrl, merge по typeRef при повторных прогонах; задача 21: ни один apply не упал из-за отсутствия S3).
- **Политика перезаписи:** поля, правленные админом вручную (`edited_fields`), импортом не перетираются; импорт трогает только managed-поля `periodId, typeCategoryId, region, attrsJsonb, referenceFileId, sourceRef` (см. architecture-review п.8). Механизм активен end-to-end: `catalog-admin.updatePlateType` дописывает в `editedFields` (merge) реально изменённые managed-поля — повторный импорт их не затирает.
- **Безопасность импорта (SSRF):** whitelist хостов включённых `import_sources` (точное совпадение), протокол только http(s), запрет IP-литералов и локальных имён (`.local/.internal`), приватные/резервные сети запрещены в т.ч. при DNS-резолве (IPv4-mapped ::ffff:x.x.x.x тоже); проверяются ВСЕ адреса имени (`dns.lookup` all:true), а не первый; проверенные IP закрепляются за соединением через undici Agent с `connect.lookup`, отдающим только их — TOCTOU/DNS-rebinding закрыт (fetch не может уйти на непроверенный адрес); редиректы — `redirect:'manual'` с перепроверкой каждого hop (≤5), таймаут запроса 15с, лимиты размера тела HTML 4 МБ / фото 10 МБ + проверка content-type; dry-run не пишет в S3 и не меняет БД (см. architecture-review п.1).
- **Джобы — владение через БД:** claim — атомарный условный UPDATE строки `ImportJob` (конкурент не отберёт джобу); при старте слота в `queued` возвращаются только ОСИРОТЕВШие `running`-джобы — с протухшим heartbeat (`heartbeat_at < now − 90с`, heartbeat пишется каждые 10с); `running` со свежим heartbeat принадлежит живому воркеру другого слота (blue-green) и не реочередуется — иначе двойное выполнение (recoverOnStartup); один активный слот обрабатывает очередь, standby чужие джобы не стартует (см. architecture-review п.2).
- **Миграции — вне слотов:** в prod миграции запускаются отдельным шагом деплоя до старта нового слота (не `migrationsRun` из каждого экземпляра); изменения схемы — expand/contract, обратно-совместимые (см. architecture-review п.3).
- Темп и отказоустойчивость: пауза ≥1.5с между запросами к одному хосту; ошибка отдельной страницы не роняет джобу (копится в `result.errors` → `stats_jsonb`); недоступное фото не валяет тип (счётчик photosSkipped). После успешного прогона проставляется `last_check_at` (любой режим), `last_import_at` — только apply.
- Результат: записи каталога + `Translation`-задачи на авто-перевод en.

### 5.2 Редкость (задача 09 — реализовано)
- Формула: `computeRarity(owners) = clamp(scaleMax − floor(log2(owners+1)×logStep), 0, scaleMax)`; параметры — `RARITY_CONFIG` в `rarity.service.ts` (`scaleMax=10`, `logStep=2`). Канонические значения: owners 0→10, 1→8, 2→7, 3→6. `owners` = число УНИКАЛЬНЫХ пользователей с экземплярами типа в статусе `in_collection` (та же семантика, что `ownersCount` витрины).
- Старт: при импорте/создании rarity=NULL — «не оценён» (решение 2026-12-26); балл появляется только при пересчёте, «0 владельцев → 10» без пересчёта не срабатывает.
- Триггеры: `scheduleRecount(typeId)` из collections.service create/update/remove экземпляра (смена состава владельцев in_collection) — микро-очередь через setImmediate с дедупликацией Id (Set), fire-and-forget (ответ HTTP не ждёт), ошибки логируются в Logger (сбой пересчёта не влияет на операции с коллекциями). Ночной полный пересчёт `fullRecount()` в 03:00 по локальному времени слота (setTimeout до ближайших 03:00 + setInterval 24ч — shortcut: @nestjs/schedule нет в зависимостях; заменить на Cron при появлении пакета).
- `rarity_manual=true` — автопересчёт пропускается (ручной балл сохраняется; override задаётся POST /api/catalog/types/:id/rarity).
- Без N+1: `recountTypes(ids)` — 1 SELECT типов + 1 GROUP BY COUNT(DISTINCT user_id) по `in_collection`; `fullRecount()` — один агрегирующий запрос по всем типам, включая 0 владельцев (LEFT JOIN); запись — только не-manual типы, у которых rarity отличается от текущего.
- Сериализация: raw-SELECT SQLite отдаёт boolean-колонку `rarityManual` как 0/1 — catalog.service (getType/getTypes/getPeriod) и rarity.service нормализуют `Boolean(row.rarityManual)` (фикс 0386468); `rarity: null` не затрагивается.
- Покрытие: unit `apps/backend/test/units/rarity.spec.ts` (21 тест (11 блоков, it.each): формула/clamp, батч recountTypes, fullRecount, очередь scheduleRecount) + мок-триггеры в `test/units/collections.spec.ts`; e2e `e2e/tests/rarity.spec.ts` (AC-10a–d: NULL-старт, первый владелец → 8, второй → 7, override админа не перетирается; асинхронность — poll GET /catalog/types/:slug).

### 5.3 Валюты (задача 06 — реализовано)

- Цена хранится только в RUB (`price_rub`). **Конвертация на бэке не делается**: витрина отдаёт `sale[].priceRub`, формулу пересчёта применяет фронт (`PriceTag`, задача 11): `price_usd = ceil2(priceRub / rates.usd)`, `price_eur = ceil2(priceRub / rates.eur)` — каноническая формула для фронта.
- **Эффективный курс** = `(rate_manual | кэш ЦБ) × (1 + marginPercent/100)`, округление **вверх** до 2 знаков (`roundUp2`; сначала ×100 → toFixed(6) — защита от float-погрешностей 90×1.1=99.000…01). Приоритет: ручной курс админа > автокурс ЦБ; margin применяется всегда. Если нет ни ручного, ни кэша ЦБ — `null` (фронт показывает только RUB).
- **CbrService**: источник `https://www.cbr-xml-daily.ru/daily_json.js`; кэш в `app_settings` — ключи `rate_usd_cbr`, `rate_eur_cbr`, `rate_cbr_updated_at` (TTL 24ч, переживает рестарты и оба слота blue/green) + in-memory кэш перед БД; ЦБ не дёргается на каждый запрос. При недоступности/битом ответе ЦБ — **fallback на последний кэш** (даже протухший); кэша нет и ЦБ недоступен → null (ручной override при этом работает).
- **Админ-настройки (таблица `app_settings`)**: `rate_usd_manual`, `rate_eur_manual` (override автозагрузки, приоритет выше ЦБ), `rate_margin_percent` (процент к курсу, дефолт 10). GET/PUT `/api/admin/settings/rates` под JwtAuthGuard+AdminGuard, мутация → `audit_log` (update/app_setting).
- **Сброс override**: PUT со значением `null` → строка `app_setting` **удаляется** (колонка `value NOT NULL`; отсутствие строки = автокурс ЦБ). Нечисловое/неположительное значение при чтении тоже трактуется как сброшенный override.
- Покрытие: unit `apps/backend/test/units/rates.spec.ts` (19 тестов, мок fetch ЦБ); e2e `e2e/tests/sale-price-conversion.spec.ts` (курсы/приоритет/округление, API-стиль) и `e2e/tests/showcase-sections.spec.ts` (витрина owners/want/sale, уникальность владельцев, цена в sale[] через API задачи 05).

### 5.4 i18n (задача 10 — реализовано)
- **Фронт:** `@nuxtjs/i18n` **v10** (апгрейд 8→10, d5cac44: v8 несовместим с unhead v2 — ломалась гидрация ВСЕХ страниц; restructure конфига: `vueI18n: 'i18n/i18n.config'`, `langDir: 'locales/'` в nuxt.config.ts); strategy `prefix_except_default` — ru дефолт БЕЗ префикса, en с `/en`; словари `i18n/locales/ru.json|en.json` (навигация, кнопки, статусы экземпляров, «не оценён»); vueI18n `fallbackLocale: ru` — нет ключа в en → русский, а не путь ключа. Cookie/Accept-Language детектор отключён осознанно (`detectBrowserLanguage: false` — ломает deeplink-и и ботов); переключение явное через URL — компонент `LanguageSwitch.vue`, смонтирован в `layouts/default` (задача 11). `$t` применён в layout и index.
- **API чтения/правил:** GET `/api/i18n/content?entity=&lang=en[&ids]` (@Public) → `{lang, count, translations}` — карта «entity:entityId:field → value» одним запросом для SSR-страниц; ids ≤500 (зеркалит BULK_BATCH_LIMIT), битый ids → 400. Отсутствие перевода = отсутствие ключа → RU-fallback на фронте. Admin PUT `/api/i18n/content` (JwtAuthGuard+AdminGuard) — ручная правка перевода админом (upsert с source='manual', значение ≤2000; повторная ручная правка перезаписывает предыдущую). **RU-локализация данных (323f545):** lang=ru в DTO GET/PUT translations; RU-описания типов (2208 manual-записей) — на RU-витрине заголовок типа = локализованная категория + период, описание типа берётся из GET /i18n/content (11ca9db); nameRu стран — scripts/fill-country-names-ru.mjs (580/580).
- **Белый список переводимого** (`TRANSLATABLE_ENTITIES`): `country|period|plate_type|type_category`; поля name/title/description.
- **Фоновый автоперевод:** очередь через `setImmediate` (паттерн RarityService задачи 09), дедуп ключом `entity:entityId:field` внутри тика event loop; fire-and-forget — импорт/CRUD не ждут перевод, ошибки только в Logger. `saveAuto`: существующую manual-строку НЕ перетирает (приоритет ручной правки); auto перезаписывается только рукой админа.
- **Триггеры — только СОЗДАНИЕ записей:** хуки в catalog-admin create* (страна→nameRu, период→titleRu, категория→nameRu, тип→description из `attrsJsonb.description`) и import-apply (название периода, описание типа). У страны при импорте хука НЕТ: WLP-парсер даёт nameEn без nameRu (EN-источник) — RU-названия стран заводит админ, его создание перехвачено в CatalogAdminService. Повторный Update сущность не ставит в очередь (shortcut: расширить при необходимости).
- **Провайдер:** интерфейс `TranslationProvider` (`enabled`, `translate(text, from, to)`) внедряется токеном `TRANSLATION_PROVIDER` — замена реализации без правок сервиса (§10.1). По умолчанию `LibreTranslateProvider`: POST `{base}/translate` (q/source/target/format=text), таймаут 15с; base URL из env `LIBRETRANSLATE_URL` (напр. http://localhost:5000); env не задан → `enabled=false`, очередь пропускается ОДИН лог «Автоперевод отключён». Кэш результата = таблица `translation` (source auto|manual).
- **Покрытие:** unit `apps/backend/test/units/i18n.spec.ts` (11 кейсов: дедуп очереди, manual-приоритет, disabled-провайдер, ошибка провайдера не блокирует очередь, fallback-карта) + e2e `e2e/tests/i18n.spec.ts` (API + SSR /en).

### 5.5 Коллекции (задача 05)
- Права: два контроллера — `CollectionsInstancesController` (мутации POST/PATCH/DELETE `/api/collections/instances[/:id]`, JwtAuthGuard — чужой экземпляр → **403**, не 404) и `CollectionsController` (публичный GET `/api/collections?userId=`, `@Public`).
- Фото: `photoFileIds` — 1–2 существующих `file.id` без дубликатов (DTO `ArrayMinSize(1)/ArrayMaxSize(2)` + `@IsNotEmpty` на `number`; сервисная проверка `inStorage=true` и MIME jpg/png/webp, `'image/jpg'` — алиас jpeg), иначе 400; в `update()` фото валидируются **до** любых мутаций — 400 без побочных эффектов; PATCH без поля фото оставляет существующие.
- Уникальность «(plateTypeId, number) среди in_collection»: проверка до записи → 409; частичный unique-индекс — backstop гонки (ошибка 23505 → 409).
- Цена: `price_rub` только у for_sale (иначе 400), у for_sale обязательна и > 0 (зеркалит CHECK в БД); уход со статуса for_sale обнуляет цену (null).
- Все мутации пишутся в `audit_log` через AuditService (create/update/delete).

### 5.6 Безопасность (обязательный раздел, уровень — современный)

Реализация по чек-листу OWASP-ориентированного уровня:
- **Аутентификация/сессии:** JWT httpOnly cookie (`Secure` в проде, `SameSite=Lax`), 24h TTL, bcrypt cost=10, пароль 8–72 симв. (72 — граница bcrypt, длиннее молча обрезается; `MaxLength(72)` в RegisterDto); защита от брутфорса (throttler на auth: 5/мин/IP + временный блок; POST /api/auth/login — отдельный бакет 5/мин/IP `@ThrottleIpOnly`, анти-spray, задача 19). **JWT_SECRET без fallback в проде:** `NODE_ENV=production` без секрета из окружения → `process.exit(1)` на старте (`assertJwtSecretPolicy` в env.ts, вызывается при импорте); в dev — дефолт + warning.
- **Авторизация:** RBAC admin/user (`RolesGuard` каркаса) + проверки владения на уровне сервиса (каждый экземпляр/объявление/сообщение — свой/участник; `from_user_id` только из JWT); запрет самоудаления: DELETE `/api/users/:id` при target==caller → 400 (83bb6c2).
- **Валидация ввода:** DTO + `class-validator`/whitelist на всех эндпоинтах; ограничение длин/форматов (номер ≤32 симв., тело сообщения ≤2000, фидбек ≤4000).
- **XSS/CSRF:** экранирование Vue по умолчанию (без `v-html` на пользовательских данных); CSP-заголовки (helmet на API — см. ниже; CSP для SSR-страниц фронта — задача 14), CSRF-безопасность через SameSite=Lax + отсутствие cookie-запросов на мутирующие с чужих доменов; CORS_ORIGIN — строгий белый список.
- **Security-заголовки (задача 19, `security-headers.ts` + main.ts):** helmet — CSP `default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'` (inline-стили Nuxt), `object-src 'none'`, `frame-ancestors 'none'`, `img-src 'self' data:` + origin MinIO из S3-env; `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; `X-Frame-Options: DENY`; `x-powered-by` скрыт (`app.disable`); `app.set('trust proxy', 1)` — реальный IP клиента за edge-nginx для троттлера. **Остаётся на задачу 14:** HTTPS/HSTS на edge-nginx (SSL Labs), UFW, fail2ban, CSP для SSR-страниц фронта (TODO в nuxt.config.ts).
- **SSRF (импорт):** whitelist хостов включённых источников, запрет IP-литералов/приватных сетей (DNS-проверка всех адресов all:true + пин проверенных IP через undici Agent), таймаут 15с, лимиты 4 МБ HTML / 10 МБ фото, перепроверка каждого редиректа, пауза ≥1.5с на хост; dry-run без записи (см. §5.1).
- **Загрузки файлов (задача 19):** `POST /api/files` — лимит 10 МБ (multer `limits.fileSize`) + MIME-whitelist jpeg/jpg/png/webp → иначе 400; `MulterLimitFilter` (глобальный) маппит `LIMIT_FILE_SIZE`/`PayloadTooLargeException` 413 platform-express в 400 (прочие HttpException/express-ошибки не трогает); whitelist проверяется и на presigned-пути (`presigned-upload`, иначе обходился бы прямым PUT в S3); `DELETE /api/files` и `update-meta` — только admin или владелец файла (чужой → 403, неизвестный fileKey → 404; FileService.deleteFile/updateFileMeta принимают caller); рандомные ключи S3, фото экземпляров 1–2 на уровне сервиса.
- **SQL/ORM:** TypeORM (параметризация), без сырых строк; миграции только через CLI/деплой.
- **Сброс пароля админом + принудительная смена (a5e36bb):** POST `/api/users/:id/reset-password` (без тела) — временный пароль генерит backend и отправляет НА EMAIL юзера (админ его не видит и не вводит); порядок: письмо ДО смены хеша — при сбое SMTP пароль не тронут. После успеха: `mustChangePassword=true` + `tokenVersion++` — все JWT юзера инвалидируются (версия в payload, jwt.strategy сверяет с БД; токены до введения поля = версия 0, обратно совместимо). Login возвращает `mustChangePassword` → фронт ведёт на `/me/force-password` (temp из письма + новый пароль); PATCH /auth/password сбрасывает флаг и инкрементит tokenVersion; перехват 401 в useApi → чистка сессии + редирект /login.
- **Auth-устойчивость (задача 19):** гонка регистрации — UNIQUE-констрейнт БД (pg 23505 / sqlite SQLITE_CONSTRAINT) в `createRegistered` → ConflictException (409) вместо прежнего 500; на уровне API register его перехватывает и выдаёт нейтральный ответ (ниже); user enumeration закрыт — register при занятом email/login и resend для неизвестного/подтверждённого email дают нейтральные ответы, идентичные успеху (те же 201/200, дубликаты и письма не создаются, причина — только во внутреннем логе); активация email — атомарный условный UPDATE (`usedAt IS NULL AND expiresAt > now`), повтор безопасен → 409.
- **Секреты:** SOPS+age (схема каркаса), `.env.local` вне git, JWT_SECRET рандомный в проде и обязательный (prod без него → exit(1)); в логи секреты не попадают.
- **Зависимости:** `npm audit` (fail on high/critical) в CI-гейте; lockfile в репо.
- **Аудит админ-действий:** таблица `audit_log` (кто/что/когда: каталог, импорт, настройки валюты, пользователи) — просмотр в админке.
- **Данные/приватность:** email не публикуется, переписка только участникам, право на удаление экземпляров у владельца; бэкапы шифруются (age) перед off-host выгрузкой.
- **Rate limiting:** in-memory троттлер (ThrottleGuard задачи 07, без внешних зависимостей, per-слот): ключ «роут+IP+идентификатор» (публичные маршруты — email/login, авторизованные — `u:<id>` из JWT); дефолт 5/мин (auth register/resend, feedback POST), для отдельных маршрутов лимит переопределяется метаданными `@ThrottleLimit(n)` (POST /api/messages — 10/мин); login — отдельный бакет только по IP (5/мин, `@ThrottleIpOnly`, задача 19); `THROTTLE_DISABLED=true` — только e2e/локально; чтение каталога не ограничивается. Покрытие: unit `task19-security.spec.ts` (31 кейс) + e2e `security.spec.ts`.

Автомодерация контента: уникальность и правила фото/цены коллекций — см. §5.5; проверки форматов загрузок — выше в разделе. Публичные данные профиля: ник/аватар/about/коллекции/объявления; email не публикуется.

### 5.7 Bulk-операции админа и seed тестовых учёток (задача 20 — реализовано)

- **Механизм батчей (`bulk.util.ts`)**: чистые функции без БД. `BULK_BATCH_LIMIT = 500`: пустой/переполненный батч → 400 (`validateBulkSize`). Валидация элементов (`validateBulkRarityItems` / `validateBulkIds`) возвращает список проблем `[{index, id, issue}]` — сервис отдаёт **400 со списком проблемных элементов; батч отклоняется ЦЕЛИКОМ, частичных успехов нет** (ТЗ задачи 20 п.3). Декораторы class-validator на элементы намеренно не используются — иначе ошибка одного элемента давала бы generic-ответ пайпа вместо списка id.
- **POST `/api/catalog/types/rarity/bulk`** `{items (1–500), override?}`: `override` по умолчанию **true** → `rarity` + `rarity_manual=true`; **`override=false` → только снять `rarity_manual`** (rarity не трогает — минимальное решение: автопересчёт задачи 09 снова берёт тип под контроль). Дубли id — побеждает последнее значение (Map); несуществующие id — не ошибка, а поле `notFound`. Ответ `{updated, notFound}`. Транзакция на батч; AuditLog — **одна запись на батч** (action `bulk_set_rarity`, ids+values в detailsJsonb).
- **DELETE `/api/catalog/types/bulk`** `{ids (1–500)}`: занятость проверяется по `collection_instance.plateTypeId` (единственный FK на plate_type в схеме). Типы, занятые экземплярами, → **409 `{blocked, deleted, notFound}`**; свободные удаляются в той же транзакции (решение оркестратора 2026-12-27: свободные удаляются, занятые списком в 409); успех → `{deleted, notFound}`. Аудит `bulk_delete_plate_type` — одна запись на батч.
- **status-bulk не реализован осознанно**: у PlateType нет поля status — статусы (`in_collection/want/for_exchange/for_sale`) принадлежат экземплярам коллекции (CollectionInstance), а не типам.
- **Порядок маршрутов**: bulk-маршруты объявлены ДО `types/:id` — иначе express-маршрутизация перехватит литерал `bulk` как `:id` (NaN → 400/404 вместо bulk-обработки).
- **Seed тестовых учёток**: `scripts/seed-test-users.mjs` + `npm run seed:test-users` — admin/collector1/collector2. Пароли генерируются crypto.randomBytes при первом создании и хранятся в `scripts/.test-credentials.local.json` (в .gitignore); повторный запуск **идемпотентен** — существующих юзеров не трогает (ни пароль, ни роль). Основной путь создания — через admin API `POST /api/users` (CreateUserDto требует email — фикс задачи 07; вход неактивированного email запрещён → флаг `email_verified` выставляется прямой записью в SQLite — осознанный выбор для локальных тест-учёток); fallback при неподнятом backend — прямая запись в SQLite (bcrypt cost 10, email NULL, email_verified=1).
- Покрытие: unit `apps/backend/test/units/bulk.spec.ts` (12 тестов: лимит, валидация элементов/ids, дубли); e2e `e2e/tests/bulk-rarity.spec.ts` (9 тестов: 100 типов одним запросом + одна запись аудита, override=false, не-admin → 403, 501 элемент → 400, notFound, 409 blocked при delete, идемпотентность seed; seed-скрипт запускается из спека через child_process).

## 6. Frontend (Nuxt 3 SSR, порт 3000)

Публичные страницы (**реализованы, задача 11**, fa8ca11): полноценный SSR (`useAsyncData`+`useApi` — данные приходят с сервера в HTML).

| Маршрут | Описание | Статус |
|---|---|---|
| `/` | поиск по типам номеров (q → /catalog?q=) + сетка континентов со счётчиками стран/типов (GET /catalog/continents) — решение пользователя (2176a85/6f4b8bf); «популярные страны» и статистика каркаса убраны | реализована (задача 11, обновлено) |
| `/catalog` | сетка континентов (плитки со счётчиками; GET /catalog/continents); режим фильтров `?q=`/`category=` сохранён | реализован (задача 11, перестроен 3223ead) |
| `/catalog/continent/[code]` | страны континента (CountryCard + счётчики; GET /catalog/countries?continent=[code]) | реализован (3223ead) |
| `/catalog/:country` | страна + её периоды + секция «Города и регионы» (regions → ?region=X; скрывается при пустых regions) (GET /catalog/countries/:slug) | реализован (задача 11) |
| `/catalog/:country/:period` | период + его типы (:period — **числовой id**: GET /api/catalog/periods/:id принимает только id, slug периода фильтром API не поддерживается) | реализован (задача 11) |
| `/plates/:slug` | витрина типа: характеристики (attrsJsonb → пары ключ/значение), эталон (referenceFile.fileKey → `/files/stream`), rarity null → «не оценён», ShowcaseTabs owners/want/sale, кнопки действий → /login | реализована (задача 11) |
| `/users/:id` | публичный профиль + коллекция (GET /users/:id — без email) | реализован (задача 11) |
| `/register` | email-регистрация (POST /auth/register) | реализована (задача 11) |
| `/activate/:token` | активация **только на клиенте** (onMounted → GET /auth/activate/:token): SSR-рендер и краулеры НЕ консюмируют одноразовый токен, сервер отдаёт нейтральное состояние «проверяем…» | реализована (задача 11) |
| `/login` | вход (каркас) | есть |
| `/me/collection`, `/me/messages`, `/me/profile` (+ редирект `/me`) | ЛК (задача 12): коллекция (фильтры по статусам, CRUD экземпляров с поиском типа и фото через /files), сообщения (incoming/outgoing, unread-бейдж, thread+ответ), профиль (аватар upload + about PATCH); клиентская загрузка под middleware auth, no-store | реализованы |
| `/users/:id` + «Написать» | композер сообщения на публичном профиле (POST /messages, только залогиненным, не себе; ClientOnly) | реализовано (задача 12) |
| `/feedback` | форма обратной связи | planned |
| `/admin/**` | админка: Пользователи/Файлы (каркас) + задачa 12: Каталог (CRUD стран/периодов/типов/категорий, фото-эталон, bulk-редкость/bulk-удаление), Импорт (источники CRUD + джобы dry-run/apply с поллингом и отчётом), Фидбек (список/done), Валюты (PUT настроек + эффективные курсы), Аудит (GET /api/audit), Переводы (RU/EN, PUT manual), модалки пользователей (правка/сброс пароля/удаление — 3559e11/a5e36bb; описание разделов — docs/admin-sections.md); дополнено: + Бэклог (CRUD задач — 2efe899), полное редактирование полей — периоды полностью (очистка годов/названий в null), модалка типа: regionEn/смена категории/годы периода/описания EN (`attrsJsonb.description`) + RU (`PUT /i18n/content lang=ru`), `/admin/i18n` — inline-правка RU-исходника (a4b0e58) | реализовано |

Компоненты: `CountryCard`/`PlateCard` (карточки стран/типов), `ShowcaseTabs` (owners/want/sale — панели рендерятся ВСЕГДА через v-show, не v-if: весь контент витрины внутри SSR-HTML), `InstanceCard` (статус+цена; аватар — бейдж с инициалами вместо фото: публичного резолва fileId→fileKey нет), `PriceTag` (RUB + USD/EUR = ceil2(priceRub/rates.usd|eur); курс грузится ОДИН раз на страницу под общим key 'rates-current'), `LanguageSwitch` смонтирован в `layouts/default`. SEO: useHead title/description (ключи i18n RU/EN) на стране/периоде/типе/профиле/регистрации. Шапка: без ссылки «Каталог», одна иконка темы (ThemeToggle — 6f4b8bf); Nuxt DevTools отключены (devtools.enabled=false, 4423615 — бейдж мешал приёмке UI); i18n: pluralRules ru/en заданы явно (vue-i18n без CLDR — иначе «1 страны»); названия стран/городов/регионов отображаются в title case через `utils/titleCase` (e6e0b7d — display-only, данные в БД mixed-регистр не трогаем; плитки континентов остаются капсом по ТЗ).

Кэш SSR: nitro `routeRules` — `swr: 60` на `/catalog/**` и `/plates/**`; `/users/**` и `/me/**` — `Cache-Control: no-store` (персональное без кэша). Известные ограничения: `/files/stream` под JwtAuthGuard — гость НЕ видит эталон-картинку (нужен публичный стрим); аватары/фото экземпляров без публичного fileId→fileKey резолва (задачи 12/15); кнопки действий на витрине ведут всех на /login (пользовательские действия ещё не реализованы). Анти-FOUC тёмной темы (8c06238): кэшируемые маршруты (`/catalog/**`, `/plates/**`, swr:60) отдают HTML без cookie-вариации — синхронный inline-скрипт в `<head>` (nuxt.config `app.head.script`) до первой отрисовки читает cookie `theme_preference` и навешивает на `<html>` `.dark` + color-scheme + инлайн-фон `#0b1020` (для light класс defensively снимается — защита от poisoned SWR-записи); `useTheme.applyHtmlClass` синхронизирует инлайн-фон при смене темы. На некэшируемых маршрутах HTML приходит с темой вовсе — SSR-плагин `theme.server`.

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
- Перевод: интерфейс `TranslationProvider` + провайдер LibreTranslate по умолчанию — self-host на том же сервере, без внешних ключей; включение — env `LIBRETRANSLATE_URL`, не задан → автоперевод отключён (§10.1 решено задачей 10); замена провайдера — токен `TRANSLATION_PROVIDER`.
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

1. ~~**Переводчик**~~ — решено 2026-12-27 (задача 10): реализован интерфейс `TranslationProvider` + LibreTranslate-адаптер по умолчанию (self-host, без внешних ключей); включается env `LIBRETRANSLATE_URL`, иначе провайдер disabled и автоперевод пропускается с логом. Замена на внешний API — подмена провайдера через токен `TRANSLATION_PROVIDER` без правок сервиса.
2. ~~**Формула редкости**~~ — решено 2026-12-27 (задача 09): реализована базовая `clamp(10 - floor(log2(owners+1)*2), 0, 10)`; пороги настраиваются через `RARITY_CONFIG` без изменения кода.
3. ~~Курс «+10%»~~ — решено 2026-12-26: эффективный курс = курс ЦБ × (1 + %/100), дефолт 10%; админ может задать курс вручную и/или изменить процент (таблица `app_settings`).
4. **MinIO self-host** на том же сервере — ок? (альтернатива: внешний S3, например Selectel/Timeweb).
5. **GitHub Actions vs ручной деплой** на старте: рекомендую сразу Actions (бесплатно для приватного репо в разумных лимитах).

## 11. Визуализации

- `docs/architecture.html` — исходная схема (С4 L1–L3 + deployment); `docs/c4.html` — читаемая C4-версия (цветовые метки обновлений по итерациям, статус-оверлей из `c4-status.js`); `docs/c4-matrix.html`, `docs/dashboard.html`, `docs/status.html` — генерируемые дашборды (не редактировать руками).
