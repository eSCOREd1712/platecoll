# Архитектура platecoll по модели C4

> Статус: v2
> Дата: 2026-12-28 (под вечерний пакет: унифицированное меню переводов /admin/i18n — content-full предзаполнение RU+EN f4e57c5; EMAIL_VERIFICATION_REQUIRED 3c7a7ce; admin photos endpoint e2526b9; сверка git↔сервер sync-check/sync-watch e209ba1; фиксы ponytail-audit 2420523..86d710b — отчёт docs/research/ponytail-audit-2026-12-28.md. Ранее: задачи 03–13, 15, 17–20 + правки UI/данных (3223ead, 323f545, a4b0e58, 8c06238 и др.); e2e полный набор — 118 passed cfcbd5f)
> Основание: `tz/01-portal-mvp.md`, `docs/architecture.md`
> Диаграммы — Mermaid C4 (рендерятся на GitHub и в mermaid.live)

---

## Уровень 1. Диаграмма контекста (System Context)

Кто пользуется системой и с чем она интегрируется.

```mermaid
C4Context
    title Platecoll — контекст системы

    Person(visitor, "Гость", "Смотрит каталог и витрины без входа")
    Person(collector, "Коллекционер", "Ведёт коллекцию, статусы хочу/в обмен/продам, переписывается")
    Person(admin, "Администратор", "Наполняет каталог, запускает импорт, правит редкость и переводы, разбирает фидбек")

    System(platecoll, "Platecoll", "Портал коллекционеров автомобильных номеров: справочник типов номеров мира, коллекции, витрина объявлений, ЛК")

    System_Ext(wlp, "worldlicenseplates.com", "Источник структуры и наполнения справочника (парсинг)")
    System_Ext(fp, "francoplaque.fr", "Доп. источник по странам Европы")
    System_Ext(an, "avtonomer.net", "Источник по советским номерам")
    System_Ext(wiki, "Wikipedia (en)", "Кросс-чек стран/систем номеров: категория «Vehicle registration plates by country» + страницы стран (задача 21)")
    System_Ext(cbr, "cbr-xml-daily.ru", "Дневной курс USD/EUR (daily_json.js)")
    System_Ext(tr, "Сервис перевода", "Машинный перевод ru→en (LibreTranslate self-host, env LIBRETRANSLATE_URL; без env автоперевод отключён — решено задачей 10)")
    System_Ext(mail, "SMTP sm48.hosting.reg.ru", "Письма: активация email, временный пароль при сбросе админом, обратная связь")

    Rel(visitor, platecoll, "Просмотр каталога и витрин", "HTTPS")
    Rel(collector, platecoll, "Коллекции, объявления, сообщения", "HTTPS / браузер")
    Rel(admin, platecoll, "Управление каталогом, импорт, модерация", "HTTPS / браузер")
    Rel(platecoll, wlp, "Парсинг страниц стран", "HTTPS, 1-2 c между запросами")
    Rel(platecoll, fp, "Парсинг страниц", "HTTPS")
    Rel(platecoll, an, "Парсинг советских номеров", "HTTPS")
    Rel(platecoll, wiki, "Парсинг категории и страниц стран", "HTTPS")
    Rel(platecoll, cbr, "Получение курса", "HTTPS, кэш 24ч")
    Rel(platecoll, tr, "Автоперевод контента", "HTTPS / локально")
    Rel(platecoll, mail, "Отправка писем", "SMTP")
```

---

## Уровень 2. Диаграмма контейнеров (Containers)

Из чего состоит система и как контейнеры связаны.

```mermaid
C4Container
    title Platecoll — контейнеры

    Person(visitor, "Гость", "")
    Person(collector, "Коллекционер", "")
    Person(admin, "Администратор", "")

    System_Boundary(platecoll, "platecoll.ru (VDS 157.228.170.91)") {
        Container(edge, "edge-nginx", "nginx:1.27-alpine", "Маршрутизация: / → frontend, /api/** → backend; blue-green upstream")
        Container(spa, "Frontend", "Nuxt 3 SSR / Nitro :3000", "Страницы (задача 11, обновлено 3223ead/6f4b8bf): / поиск + сетка континентов, /catalog сетка континентов (+режим ?q=/category= сохранён), /catalog/continent/[code], /catalog/:country (+секция «Города и регионы»), /catalog/:country/:period (id), /plates/:slug витрина (v-show все панели в SSR-HTML), /users/:id, /register, /activate/:token (client-only), /me/force-password (принудительная смена после сброса админом); ЛК /me/* и админка /admin/** (модалки пользователей: сброс пароля/смена email); i18n RU/EN (@nuxtjs/i18n v10 + pluralRules ru/en) + useHead SEO; шапка: одна иконка темы, без ссылки «Каталог»; DevTools off; routeRules swr:60 /catalog/**+/plates/**, no-store /users/**+/me/**, security-заголовки X-Frame-Options DENY/nosniff/Referrer-Policy на '/**' (5385173, аудит п.6); админка: + Бэклог (CRUD задач — 2efe899), полное редактирование полей каталога — периоды с очисткой в null, regionEn, смена категории, описания EN+RU, inline RU в /admin/i18n (a4b0e58); /admin/i18n — унифицированное меню переводов: таб «Контент справочников» с предзаполнением RU+EN всех записей четырёх справочников (content-full), раздельные кнопки правки RU/EN, единый поиск по RU/EN-значениям (f4e57c5); модалка типа в админ-каталоге: секция «Фото» (эталон из БД + манифест photo-availability.json, e2526b9); анти-FOUC тёмной темы — синхронный inline-скрипт в <head>: cookie theme_preference → .dark + фон #0b1020 до отрисовки, корень под SWR без cookie-вариации (8c06238)")
        Container(api, "Backend API", "Nest.js :3001", "REST /api/*: каталог, коллекции, объявления, сообщения, фидбек, импорт, редкость, бэклог задач (task_backlog CRUD, 2efe899); admin GET /api/admin/i18n/content-full (предзаполнение RU+EN, f4e57c5) и GET /api/catalog/types/:slug/photos (эталон+манифест, e2526b9); переключатель EMAIL_VERIFICATION_REQUIRED=false → emailVerified сразу (3c7a7ce)")
        ContainerDb(db, "База данных", "PostgreSQL 16", "Каталог, экземпляры, сообщения, переводы, джобы")
        ContainerDb(s3, "Хранилище фото", "MinIO (S3)", "Фото-эталоны типов, фото экземпляров (1-2), аватары")
        Container(mio, "Импорт-воркер", "ImportModule (тот же процесс, что Backend API)", "Джобы импорта: поллинг очереди 2с, claim условным UPDATE, heartbeat 10с, восстановление ОСИРОТЕВШИХ running→queued при старте слота (heartbeat < 90с); SSRF-guard; парсеры: WLP (полный), wikipedia (кросс-чек категорий/страниц, задача 21), avtonomer/francoplaque — stub, fixture — локальный HTML для тестов/e2e; IMPORT_PHOTO_MODE auto|skip|s3 — без S3 фото не качаются, URL копятся в манифест data/photo-availability.json")
        Container(mailer, "Mailer", "nodemailer", "Письма через SMTP reg.ru")
    }

    System_Ext(wlp, "worldlicenseplates.com", "")
    System_Ext(cbr, "API ЦБ РФ", "")
    System_Ext(mail, "SMTP reg.ru", "")

    Rel(visitor, edge, "Открывает страницы", "HTTPS")
    Rel(collector, edge, "Действия в ЛК", "HTTPS")
    Rel(admin, edge, "Админка, запуск импорта", "HTTPS")
    Rel(edge, spa, "/", "HTTP")
    Rel(edge, api, "/api/**", "HTTP")
    Rel(spa, api, "SSR + клиентские вызовы", "/api через routeRules proxy")
    Rel(api, db, "Чтение/запись", "TypeORM, TCP 5432")
    Rel(api, s3, "Загрузка/выдача фото", "S3 SDK")
    Rel(mio, wlp, "Парсинг", "HTTPS")
    Rel(mio, db, "Upsert записей", "TypeORM")
    Rel(mio, s3, "Скачивание фото-эталонов", "S3 SDK")
    Rel(api, cbr, "Курс", "HTTPS, кэш 24ч")
    Rel(mailer, mail, "SMTP", "TCP 587/465")
```

---

## Уровень 3. Диаграмма компонентов (Components)

Состав backend API — новые модули поверх каркаса.

```mermaid
C4Component
    title Backend API — компоненты

    Container_Boundary(api, "Nest.js API :3001") {
        Component(catalog, "CatalogModule", "Nest module — реализован (задача 03)", "Страны, периоды, типы, категории, группы стран, определения атрибутов, фото-эталон (referenceFileId); catalog.service (публичное чтение + витрина без N+1), catalog-admin.service/controller (CRUD под AdminGuard, audit_log; bulk rarity/delete — батч ≤500, задача 20), type-filters, slug.util, bulk.util; иерархия «Континент → Страна → (Города/регионы) → Типы»: GET /api/catalog/continents (6 кодов af/am/as/eu/oc/other), фильтр ?continent= у /countries, regions из plate_type.region у /countries/:slug (3223ead); admin GET /api/catalog/types/:slug/photos (e2526b9): эталон referenceUrl на публичный стрим + manifestPhotoUrl из photo-availability.json по sourceRef, неизвестный slug → 404")
        Component(import, "ImportModule", "Nest module — реализован (задача 04)", "Источники: admin-CRUD (import-admin.controller, audit_log) + SSRF-whitelist хостов включённых (import-source.service). Джобы: POST → 202, claim условным UPDATE, heartbeat 10с, осиротевшие running→queued при старте слота (heartbeat < 90с) (import-job.service + import-runner.service, поллинг 2с). safe-fetch: whitelist/DNS/IP-запрет (все адреса all:true + пин проверенных IP через undici Agent connect.lookup), redirect manual с перепроверкой hop'ов, 15с, 4/10 МБ, ≥1.5с на хост. Парсеры: wlp-parser (worldlicenseplates полный) + wikipedia-адаптер (категория ~240 страниц + страницы стран, upsert по slug, sourceRef `wikipedia:<page>#<section>`; задача 21) + stub-адаптеры avtonomer/francoplaque + fixture (локальный HTML, AC-11); фото apply: IMPORT_PHOTO_MODE auto|skip|s3 (без MinIO — манифест photo-availability.json вместо загрузки в S3). apply: upsert страна slug / период (countryId,from,to) / тип sourceRef; edited_fields не перетираются (updatePlateType дописывает реально изменённые managed-поля в editedFields); rarity=NULL; фото dedup sha256")
        Component(collections, "CollectionsModule", "Nest module — реализован (задача 05)", "Экземпляры: номер (непустой ≤32), фото 1-2 без дубликатов (валидация до save — 400 без побочных эффектов), статусы; уникальность 'в коллекции' (409 + partial index); owner-only 403; публичные агрегаты GET /api/collections?userId= (без N+1); два контроллера: instances (JWT-мутации) + collections (@Public GET)")
        Component(listings, "ListingsModule", "Nest module — реализован (задача 06)", "Курсы валют + объявления 'продам': cbr.service (cbr-xml-daily.ru, кэш 24ч в app_settings, fallback), settings.service (ручной курс/%, сброс null → удаление строки), rates.service (эффективный курс = (manual|ЦБ)×(1+margin%), ceil2), rates-public.controller (GET /api/rates/current публично), admin-settings.controller (GET/PUT /api/admin/settings/rates, audit); конвертация цены — на фронте (PriceTag): ceil2(priceRub / курс)")
        Component(rarity, "RarityModule", "Nest module — реализован (задача 09)", "Авто-редкость: computeRarity = clamp(10 - floor(log2(owners+1)*2), 0, 10), параметры RARITY_CONFIG (scaleMax=10, logStep=2); owners = уникальные пользователи with экземплярами in_collection. Триггер scheduleRecount(typeId) из create/update/remove collections (микро-очередь setImmediate + дедуп, fire-and-forget, ошибки в лог); ночной fullRecount 03:00 (setTimeout+setInterval — shortcut, без @nestjs/schedule). rarity_manual=true — пропуск автопересчёта. Без N+1: 1 GROUP BY на батч, 1 агрегат на full recount")
        Component(messages, "MessagesModule", "Nest module — реализован (задача 08)", "Внутренняя переписка: POST {toUserId, body ≤2000} — from только из JWT (подмена невозможна), себе → 400, получатель не найден → 404, троттлер 10/мин; списки incoming/outgoing с пагинацией → {items,total}; unread-count; thread/:userId (оба направления, чужая/пустая → 403, неизвестный пользователь → 404, входящие помечаются прочитанными при чтении); контекст типа/экземпляра — софт-ссылки без FK")
        Component(feedback, "FeedbackModule", "Nest module — реализован (задача 08)", "Форма авторизованным (body ≤4000, 5/мин): запись БД status=new + письмо админу через MailerService (env ADMIN_EMAIL или первый admin с email; console-транспорт → data/outbox); сбой почты не откатывает запись (emailedAt null); admin GET /api/feedback и PATCH :id {status:done} (JwtAuthGuard+AdminGuard, аудит), alias /api/admin/feedback*")
        Component(mailer, "MailerModule", "nodemailer — реализован (задача 07)", "SMTP sm48.hosting.reg.ru; MAIL_TRANSPORT=console|smtp (креды только из env); шаблоны активации RU/EN; console-режим (dev/test/e2e без SMTP): JSON в data/outbox/*.json + data/mail.log")
        Component(i18n, "I18nContentModule", "Nest module — реализован (задача 10)", "Интерфейс TranslationProvider + LibreTranslateProvider (env LIBRETRANSLATE_URL; нет env → disabled, очередь пропускается с логом); фоновая очередь setImmediate (паттерн rarity), дедуп entity:id:field; admin PUT /api/i18n/content (source=manual) не перетирается auto; публичный GET /api/i18n/content → карта «entity:id:field» → value (нет перевода → нет ключа → RU-fallback); ContentFullService + I18nAdminContentController (f4e57c5): admin GET /api/admin/i18n/content-full?entity= — все записи сущности: RU из колонок (country→nameRu, period→titleRu, type_category→nameRu, plate_type→translation lang=ru) + эффективный EN (translation ?? базовый источник) для предзаполнения /admin/i18n")
        Component(backlog, "BacklogModule", "Nest module — реализован (2efe899)", "Бэклог задач админки (пожелания/идеи): admin-CRUD /api/admin/backlog (JwtAuthGuard+AdminGuard) — список новые первыми, POST {title ≤2000} → 201, PATCH status open↔done, DELETE; мутации → audit_log; сущность task_backlog (title varchar 2000, status open|done — CHECK в DDL, индекс по status; диалект-агностик миграция AddTaskBacklog); страница /admin/backlog + пункт меню «Бэклог» (unit backlog.spec + e2e backlog.spec)")
        Component(authUsers, "Auth / Users / Files", "реализован (задачи 07, 19)", "JWT cookie+Bearer, роли admin/user, S3 files; регистрация с подтверждением email: одноразовый токен 24ч (email_activation), вход неактивированного → 403, resend 5/мин; ThrottleGuard in-memory (роут+IP+email/login; пер-маршрутный лимит через @ThrottleLimit(n) — задача 08); публичный профиль GET /api/users/:id без email; задача 19: нейтральные register/resend (анти-enumeration), атомарная активация (условный UPDATE), login — отдельный бакет 5/мин/IP (@ThrottleIpOnly), файлы: 10 МБ + MIME-whitelist → 400, DELETE/update-meta — admin/владелец (403/404), helmet CSP + trust proxy; сброс пароля админом (a5e36bb): POST /users/:id/reset-password — временный пароль письмом НА EMAIL юзера (письмо до смены хеша), tokenVersion/mustChangePassword (старые JWT → 401), флоу /me/force-password; смена email админом → повторное activation-письмо (3559e11); запрет самоудаления (83bb6c2): DELETE /users/:id при target==caller → 400 «Нельзя удалить собственную учётную запись» — отказ до удаления и до audit-записи; trust proxy 'uniquelocal' (2420523, аудит п.1): req.ip = реальный клиент за цепочкой nginx-proxy→edge→Nitro, per-IP троттлер не общий на весь сайт; EMAIL_VERIFICATION_REQUIRED=false (3c7a7ce) → register/админ-создание/смена email дают emailVerified=true сразу без письма (default true); seedAdmin в production без ADMIN_PASSWORD → отказ стартовать (4a9cb5c, аудит п.5)")
    }

    ContainerDb(db, "PostgreSQL 16", "")
    ContainerDb(s3, "MinIO", "")
    Container(front, "Frontend (Nuxt)", "")

    Rel(front, catalog, "/api/catalog/*", "public-чтение; admin CRUD через AdminGuard")
    Rel(front, backlog, "/api/admin/backlog", "admin CRUD (JwtAuthGuard+AdminGuard)")
    Rel(front, collections, "/api/collections/*", "instances: user (JWT, чужое → 403); агрегаты: публично")
    Rel(catalog, db, "TypeORM")
    Rel(collections, rarity, "scheduleRecount (состав владельцев)")
    Rel(collections, db, "TypeORM")
    Rel(collections, s3, "фото экземпляров")
    Rel(listings, db, "TypeORM")
    Rel(import, db, "upsert")
    Rel(import, s3, "эталоны")
    Rel(rarity, db, "пересчёт")
    Rel(messages, db, "")
    Rel(feedback, db, "")
    Rel(feedback, mailer, "письмо админу")
    Rel(authUsers, mailer, "письмо активации")
    Rel(i18n, db, "translations")
    Rel(backlog, db, "task_backlog")
```

**Ключевые решения на этом уровне** (из `docs/architecture.md` §5):
- Уникальность экземпляров — частичный unique-индекс в PG + дубль-проверка в сервисе (SQLite dev).
- Витрина — один агрегирующий запрос (без N+1).
- Поиск по типам (`q`) — по slug и region, регистронезависимо: `LOWER+LIKE` (портируемо SQLite/PG, ILIKE не используется); у PlateType нет поля «название» намеренно (названия не переводятся, переводы описаний — задача 10).
- Админ-CRUD каталога — JwtAuthGuard+AdminGuard, мутации пишутся в audit_log; статусы экземпляров — единый набор `in_collection/want/for_exchange/for_sale`.
- Импорт — очередь = строки `import_job`: claim условным UPDATE (атомарно и на SQLite, и на PG), единственный воркер слота (поллинг 2с), heartbeat 10с, восстановление ОСИРОТЕВШИХ `running`→`queued` при старте слота (heartbeat < 90с, живой воркер другого слота не реочередуется); BullMQ/Redis не нужны; все HTTP-загрузки — через SSRF-guard (whitelist доменов включённых источников, DNS-проверка приватных сетей для всех адресов + пин проверенных IP, ручной обход редиректов, лимиты/таймауты, пауза ≥1.5с на хост).
- Регистрация (задача 07) — email-подтверждение: одноразовый токен 24ч (`email_activation`); activate: повтор → 409, просрочен → 410, неизвестен → 404; вход неактивированного → 403; ThrottleGuard — in-memory счётчик 5/мин по роуту+IP+email/login (THROTTLE_DISABLED для e2e); Mailer console-режим (data/outbox + mail.log) для dev/test/e2e без реального SMTP; админ-создание POST /api/users шлёт то же activation-письмо (задача 12; email обязателен — CreateUserDto @IsEmail, фикс задачи 07; Users↔Auth через forwardRef).
- Безопасность app-уровня (задача 19) — гонка регистрации: UNIQUE-констрейнт (pg 23505 / sqlite SQLITE_CONSTRAINT) → 409 вместо 500; user enumeration закрыт нейтральными ответами (register при занятом email/login и resend неизвестного/подтверждённого → те же 201/200 как при успехе, письма нет, причина в лог); активация — атомарный условный UPDATE (`usedAt IS NULL AND expiresAt > now`); JWT_SECRET в prod без секрета → exit(1) на старте (`assertJwtSecretPolicy`, env.ts); bcrypt cost=10, пароль ≤72 симв.; login — отдельный бакет 5/мин/IP (`@ThrottleIpOnly`, анти-spray); файлы: 10 МБ + MIME-whitelist → 400 (MulterLimitFilter маппит 413→400), whitelist и на presigned-пути, DELETE/update-meta — admin/владелец (403/404); helmet (CSP default/script 'self', style +unsafe-inline, object/frame-ancestors 'none', img self+data:+MinIO), nosniff, Referrer-Policy, X-Frame-Options DENY, x-powered-by скрыт, `trust proxy 'uniquelocal'` (2420523, аудит п.1 — req.ip = реальный клиент за цепочкой nginx-proxy→edge→Nitro; src/trust-proxy.ts); security-заголовки SSR-страниц через routeRules `'/**'` (5385173, аудит п.6). Остаётся на задачу 14: HTTPS/HSTS/SSL Labs на edge, UFW, fail2ban, полный CSP для SSR-страниц.
- Редкость (задача 09) — пересчёт от мутаций коллекций асинхронный: scheduleRecount → микро-очередь setImmediate (дедуп по Id, fire-and-forget, ошибки в лог) + ночной full recount 03:00 (shortcut: setTimeout+setInterval вместо @nestjs/schedule); rarity_manual=true пропускается; raw-SELECT SQLite нормализует rarityManual через Boolean() (0/1 → boolean).
- Сообщения и обратная связь (задача 08) — отправитель сообщений берётся ТОЛЬКО из JWT (поля `from` в DTO нет, whitelist отбрасывает лишнее); троттлер расширен обратно-совместимо: лимит маршрута метаданными `@ThrottleLimit(n)` (messages — 10/мин, feedback/auth — дефолт 5/мин); письмо фидбека админу после записи в БД — сбой почты не откатывает запись (`emailedAt` остаётся null); thread доступен только участникам (чужая/пустая переписка → 403), входящие помечаются прочитанными при открытии.
- Каталог «Континент → Страна → (Города/регионы) → Типы» (3223ead) и RU-данные: GET /api/catalog/continents (счётчики стран/типов × 6 кодов), ?continent= фильтр стран, regions группировкой plate_type.region (плитки → ?region=X); бэкфилл scripts/fill-continents.mjs заполнил континент всем 580 странам (af 92 / am 277 / as 64 / eu 87 / oc 42 / general('other') 18, NULL=0); города наполняются источниками. RU-локализация (323f545/11ca9db): nameRu у всех 580 стран, lang=ru в i18n-DTO, 2208 manual-переводов описаний типов; импорт без S3 (527abc1): манифест фото-URL data/photo-availability.json; Wikipedia-адаптер (6cc9aa0) — cross-check стран/систем. Итого после прогонов задачи 21: 580 стран / 4136 типов; размещение фото в MinIO — пенд.
- Bulk-операции и seed (задача 20) — батч ≤500 (`bulk.util.ts`): проблемный элемент отклоняет батч ЦЕЛИКОМ (400 со списком problems, частичных успехов нет), транзакция на батч, AuditLog одна запись на батч (ids+values в detailsJsonb); rarity-bulk: override=true по умолчанию (rarity+rarity_manual=true), override=false — только снять флаг (rarity не трогает); delete-bulk: типы, занятые экземплярами, → 409 {blocked} (свободные удаляются в той же транзакции); status-bulk неприменим (у PlateType нет поля status — статусы у экземпляров); seed тестовых учёток — `npm run seed:test-users` (admin/collector1/collector2, идемпотентен, креды в gitignored `scripts/.test-credentials.local.json`, email_verified прямой записью).
- Финальная актуализация (пять коммитов): **titleCase** (e6e0b7d) — страны/города/регионы отображаются в title case через `utils/titleCase` (display-only; данные в БД mixed-регистр не трогаются; плитки континентов остаются капсом по ТЗ). **Полное admin-редактирование** (a4b0e58) — UpdatePeriodDto nullable-поля принимают явный null (очистка годов/названий периода), Create/UpdatePlateTypeDto принимают `regionEn` (getType его отдаёт), модалка типа: смена категории, годы периода, описания EN (`attrsJsonb.description`) и RU (`PUT /i18n/content lang=ru`); `/admin/i18n` — inline-правка RU-исходника. **Анти-FOUC** (8c06238) — `/catalog/**` и `/plates/**` под SWR-кэшем без cookie-вариации: синхронный inline-скрипт в `<head>` до первой отрисовки применяет тему из cookie `theme_preference` (`.dark` + инлайн-фон `#0b1020`; light класс defensively снимает — защита от poisoned SWR-записи), `useTheme.applyHtmlClass` синхронизирует инлайн-фон при смене темы; на некэшируемых маршрутах HTML уже приходит с темой (SSR-плагин `theme.server`). **Запрет самоудаления** (83bb6c2) — см. компонент Auth/Users.
- Ponytail-audit pre-first-push (2026-12-28, отчёт `docs/research/ponytail-audit-2026-12-28.md`) — фиксы пп.1–7 коммитами 2420523..86d710b: trust proxy uniquelocal; env-файлы сервисов исключены из git-индекса (*.example-шаблоны); ansible unarchive без creates (инфра-файлы обновляются каждым деплоем); автобэкапы pg+MinIO (`scripts/deploy/backup.sh`, cron 04:00, ротация 7 дней, восстановление — deployment.md §9b); seedAdmin crash в prod без ADMIN_PASSWORD; SSR-заголовки на '/**'; client_max_body_size 20M (вместо 1000M/500M). Версионный контроль git↔сервер (e209ba1): record-revision.sh пишет REVISION после деплоя; `npm run sync:check`/`sync:watch` (каждые 30 мин, дедуп state-файла) — Telegram при DRIFT/NO-DEPLOY.

---

## Уровень 4. Код (Code)

Не документируется на этом этапе: каркас уже задан, классы появят осмысленный уровень детализации после реализации модулей. Для новых модулей уровень 4 = исходный код (`apps/backend/src/<module>/`).

---

## Уровень развертывания (Deployment)

```mermaid
C4Deployment
    title Деплой на VDS 157.228.170.91

    Deployment_Node(vds, "VDS 157.228.170.91", "Docker Host") {
        Deployment_Node(proxy, "nginx-proxy сеть", "nginxproxy + acme-companion") {
            Container(edge, "edge-nginx", "nginx:1.27-alpine", "VIRTUAL_HOST=platecoll.ru, TLS Let's Encrypt")
        }
        Deployment_Node(slotBlue, "Слот blue", "compose: slot_blue") {
            Container(feBlue, "frontend-blue", "Nitro :3000", "")
            Container(beBlue, "backend-blue", "Nest :3001", "")
        }
        Deployment_Node(slotGreen, "Слот green (standby)", "compose: slot_green") {
            Container(feGreen, "frontend-green", "Nitro :3000", "")
            Container(beGreen, "backend-green", "Nest :3001", "")
        }
        ContainerDb(pg, "PostgreSQL 16", "", "общий, вне слотов")
        ContainerDb(minio, "MinIO", "", "бакет platecoll")
    }

    Deployment_Node(ci, "GitHub Actions", "CI") {
        Container(action, "build+push", "GHCR: ghcr.io/escored1712/*", "по push в master (пуш — только по команде пользователя)")
    }

    Deployment_Node(admin_machine, "Машина администратора", "deploy_local.sh") {
        Container(dsh, "deploy_local.sh", "SSH (новая пара ключей) → ansible → deploy_0downtime.sh --pull", "")
    }

    Rel(action, vds, "образы", "GHCR pull")
    Rel(dsh, vds, "деплой", "SSH")
    Rel(edge, feBlue, "upstream (переключаемый)", "HTTP")
    Rel(feBlue, beBlue, "/api/** proxy", "HTTP")
    Rel(beBlue, pg, "")
    Rel(beBlue, minio, "")
```

---

## Связь с другими документами

- ТЗ: `tz/01-portal-mvp.md`
- Общая архитектура (детали механизмов): `docs/architecture.md`
- Визуализация: `docs/architecture.html`
- Отчёт аудита pre-first-push: `docs/research/ponytail-audit-2026-12-28.md` (фиксы 2420523..86d710b)
- Открытые вопросы — `docs/architecture.md` §10 (MinIO, способ деплоя; переводчик решён задачей 10).
