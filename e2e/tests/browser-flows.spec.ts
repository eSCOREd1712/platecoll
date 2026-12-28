import { test, expect } from '@playwright/test';
import axios from 'axios';
import fs from 'fs';
import path from 'path';

// Браузерные сквозные сценарии (задача 13, ТЗ §10) — через реальный UI.
// Стиль как в basic.spec.ts: обычный page из @playwright/test (browserName chromium
// из конфига), FRONTEND :3000 (Nuxt SSR), данные создаются/чистятся через admin API
// backend :3001 (цепочка каталога — как в showcase-sections.spec.ts).
//
// Сценарий 1 «Регистрация → активация → вход»: /register → письмо активации в
//   apps/backend/data/outbox (console-транспорт mailer; при выключенной
//   верификации A2 письма нет — юзер verified сразу, активация пропускается)
//   → токен из письма → /activate/<token> → экран успеха → /login → вход →
//   гейтинг по роли: юзер (role=user) редиректится с /admin на главную, в
//   шапке виден «Кабинет», но НЕ «Админ» (ссылка только для role=admin,
//   ClientOnly по cookie + роль из /auth/me).
// Сценарий 2 «Гость-витрина»: /catalog → Европа → карточка страны → регион →
//   период → тип → /plates/<slug>: эталон-блок, табы «У кого есть/Хочу купить/
//   Продают», «Не оценён» (rarity null), действия → /login. Плюс фильтр:
//   категория → «Показать» → состояние в URL-query + выдача типов.
//   Иерархия «регионы первичны» (решение 2026-12-28): на странице страны
//   секция «Города и регионы» главная, «Периоды выпуска» скрыты — годы
//   доступны через ?region=X (периоды выбранного региона).
//
// Cleanup: юзер — admin DELETE /users/:id (id ищется по логину в GET /users);
// каталог-цепочка — admin DELETE types/periods/countries/categories (обратный
// порядок FK). Письма в outbox не удаляются (как в auth-register.spec.ts).
// Запуск: backend :3001 (THROTTLE_DISABLED=true) + frontend :3000 живы.

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';
const OUTBOX_DIR = process.env.MAIL_OUTBOX_DIR
  ? path.resolve(process.cwd(), process.env.MAIL_OUTBOX_DIR)
  : path.resolve(process.cwd(), 'apps/backend/data/outbox');

const TOKEN_RE = /\/activate\/([0-9a-f]{64})/;
const PASSWORD = 'E2e-Flow-Passw0rd'; // RegisterDto: минимум 8 символов
const stamp = Date.now();
const uniq = `e2e-flow-${stamp}`;

// Уникальная цепочка каталога для сценария 2 (slug'и — с timestamp, имена для UI).
const CATEGORY_NAME = 'Категория flow';
const CATEGORY_SLUG = `e2e-flow-cat-${uniq}`;
const COUNTRY_NAME = 'Страна flow';
const COUNTRY_SLUG = `e2e-flow-country-${uniq}`;
const PERIOD_TITLE = 'Период flow';
const TYPE_SLUG = `e2e-flow-type-${uniq}`;
const REGION = 'Region-flow';

// Новый пользователь для сценария 1 (email уникален timestamp'ом).
const REG_EMAIL = `e2e-flow-${stamp}-reg@test.local`;
const REG_NICK = `e2e-flow-user-${stamp}`;

// ──Helpers ─────────────────────────────────────────────────────────

let adminTokenCache: string | null = null;
async function adminToken(): Promise<string> {
  if (!adminTokenCache) {
    const res = await axios.post(`${API_URL}/auth/login`, {
      login: 'admin',
      password: 'admin123',
    });
    adminTokenCache = res.data.access_token;
  }
  return adminTokenCache!;
}

/**
 * Самый свежий активационный токен для email из письма в outbox.
 * null — письма нет: при EMAIL_VERIFICATION_REQUIRED=false (задача A2)
 * register юзера создаёт verified сразу и письмо НЕ отправляет — шаг
 * активации в сценарии пропускается, вход доступен сразу.
 */
function latestMailToken(email: string): string | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(OUTBOX_DIR).filter((f) => f.endsWith('.json'));
  } catch {
    throw new Error(`Outbox не найден: ${OUTBOX_DIR}`);
  }
  interface Mail { sentAt: string; to: string; text: string; html: string }
  const mails: Mail[] = [];
  for (const f of files) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(OUTBOX_DIR, f), 'utf8')) as Mail;
      if (rec.to === email) mails.push(rec);
    } catch {
      // чужие/битые файлы пропускаем
    }
  }
  if (!mails.length) return null;
  mails.sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1));
  const m = (mails[0].text + '\n' + mails[0].html).match(TOKEN_RE);
  expect(m, `ссылка /activate/<token> в письме для ${email}`).not.toBeNull();
  return m![1];
}

interface ChainIds { categoryId?: number; countryId?: number; periodId?: number; typeId?: number }

/** Удалить созданные сущности (в обратном порядке FK), игнорируя ошибки. */
async function cleanupCatalog(ids?: ChainIds) {
  if (!ids) return;
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  if (ids.typeId) await axios.delete(`${API_URL}/catalog/types/${ids.typeId}`, h).catch(() => {});
  if (ids.periodId) await axios.delete(`${API_URL}/catalog/periods/${ids.periodId}`, h).catch(() => {});
  if (ids.countryId) await axios.delete(`${API_URL}/catalog/countries/${ids.countryId}`, h).catch(() => {});
  if (ids.categoryId) await axios.delete(`${API_URL}/catalog/categories/${ids.categoryId}`, h).catch(() => {});
}

// ──1. Регистрация → активация → вход (UI) ──────────────────────────

test.describe('browser flow: регистрация → активация → вход (задача 13, ТЗ §10)', () => {
  test.afterAll(async () => {
    // Cleanup юзера: admin DELETE /users/:id; id ищем по логину в GET /users.
    try {
      const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
      const res = await axios.get(`${API_URL}/users`, h);
      const found = (res.data as Array<{ id: number; login: string }>).find((u) => u.login === REG_NICK);
      if (found) {
        await axios.delete(`${API_URL}/users/${found.id}`, h).catch(() => {});
      }
    } catch {
      // backend недоступен — юзер остаётся, чистить вручную
    }
  });

  test('register → письмо (outbox) → activate → вход → главная (гейтинг: юзер не видит /admin и «Админ»)', async ({ page }) => {
    // ── /register: email + пароль + никнейм → «Зарегистрироваться» ──
    await page.goto(`${BASE_URL}/register`);
    // Ждём гидратацию (ClientOnly-ссылка хедера рендерится только на клиенте):
    // до неё v-model не привязан, а vModelText.mounted при монтировании затрёт
    // заполленные поля пустым состоянием — submit уйдёт с пустым email и будет
    // заблокирован HTML5-валидацией (required), POST /auth/register не отправится.
    await expect(page.getByRole('link', { name: 'Регистрация', exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByPlaceholder('you@example.com').fill(REG_EMAIL);
    await page.getByPlaceholder('••••••••').fill(PASSWORD);
    await page.getByPlaceholder('ivan').fill(REG_NICK);
    await page.getByRole('button', { name: 'Зарегистрироваться' }).click();

    // Состояние «письмо со ссылкой активации отправлено».
    await expect(page.getByText('Аккаунт создан')).toBeVisible({ timeout: 15_000 });

    // ── Активация: письмо в outbox (console-транспорт mailer) → токен →
    // /activate/<token> → экран успеха. При выключенной верификации (A2:
    // EMAIL_VERIFICATION_REQUIRED=false) письма нет — юзер уже verified,
    // шаг пропускаем и идём сразу ко входу.
    const token = latestMailToken(REG_EMAIL);
    if (token) {
      await page.goto(`${BASE_URL}/activate/${token}`);
      await expect(page.getByText('Email успешно подтверждён')).toBeVisible({ timeout: 15_000 });

      // ── Переход ко входу ──
      await page.getByRole('link', { name: 'Перейти ко входу' }).click();
      await page.waitForURL(/\/login$/, { timeout: 15_000 });
    } else {
      await page.goto(`${BASE_URL}/login`);
    }

    // Та же гонка гидратации на форме логина (пароль затирается до v-model).
    await expect(page.getByRole('link', { name: 'Регистрация', exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByPlaceholder('admin').fill(REG_NICK);
    await page.getByPlaceholder('••••••••').fill(PASSWORD);
    await page.getByRole('button', { name: 'Войти' }).click();
    // Гейтинг по роли (фикс): login.vue делает navigateTo('/admin'), но
    // middleware admin видит role=user и редиректит юзера на главную.
    await page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 });

    // ── Авторизованное состояние: шапка default-layout «Кабинет» есть,
    // «Админ» — ТОЛЬКО для роли admin (юзер его не видит). ──
    // (ClientOnly-блок хедера подставляется гидратацией по cookie auth_logged_in;
    // роль подтягивается GET /auth/me — до ответа «Админ»-ссылки нет.)
    await page.goto(`${BASE_URL}/`);
    // exact: false через регэксп: в ссылку входит бейдж логина («Кабинет <login>»).
    await expect(page.getByRole('link', { name: /Кабинет/ })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('link', { name: 'Админ', exact: true })).toHaveCount(0);
  });
});

// ──2. Гость-витрина + фильтр каталога (UI) ─────────────────────────

test.describe('browser flow: гость-витрина и фильтр каталога (задача 13, ТЗ §10)', () => {
  let chain: ChainIds | undefined;

  test.beforeAll(async () => {
    // Цепочка категория+страна+период+тип через admin API (как showcase-sections.spec).
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const cat = await axios.post(`${API_URL}/catalog/categories`, { nameRu: CATEGORY_NAME, slug: CATEGORY_SLUG }, h);
    const country = await axios.post(
      `${API_URL}/catalog/countries`,
      { nameRu: COUNTRY_NAME, slug: COUNTRY_SLUG, continent: 'eu', status: 'current' },
      h,
    );
    const period = await axios.post(
      `${API_URL}/catalog/periods`,
      { countryId: country.data.id, fromYear: 1900, toYear: 2050, titleRu: PERIOD_TITLE },
      h,
    );
    const type = await axios.post(
      `${API_URL}/catalog/types`,
      { periodId: period.data.id, typeCategoryId: cat.data.id, form: 'rect', region: REGION, slug: TYPE_SLUG },
      h,
    );
    chain = {
      categoryId: cat.data.id,
      countryId: country.data.id,
      periodId: period.data.id,
      typeId: type.data.id,
    };
  });

  test.afterAll(async () => {
    await cleanupCatalog(chain);
  });

  test('гость: /catalog → Европа → страна → регион → период → витрина типа (эталон, табы, «Не оценён», действия → /login)', async ({ page }) => {
    // ?e2e=... — уникальный query против возможного stale SWR-кэша /catalog (60с).
    await page.goto(`${BASE_URL}/catalog?e2e=${uniq}`);

    // ── /catalog — КАРТА континентов (28.12): клик по силуэту Европы ──
    const europeShape = page.locator('svg[role=group] path[aria-label="Европа"]');
    await expect(europeShape).toBeVisible({ timeout: 15_000 });
    // Гидратация: SSR-карта видна сразу, но обработчик клика вешается Vue
    // только после гидратации — ждём завершения (навигация не сработает до него).
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1000);
    // force-клик ненадёжен: центр bbox может попасть в «дыру» полигона (море),
    // где event перехватывает родительский svg. Реальный юзер кликает по суше —
    // работает; e2e проверяет ПРОВОДКУ: синтетический click прямо по path.
    await europeShape.dispatchEvent('click');
    await page.waitForURL(/\/catalog\/continent\/eu/, { timeout: 15_000 });

    // ── Карточка страны → клик ──
    await expect(page.getByRole('heading', { name: COUNTRY_NAME, exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('heading', { name: COUNTRY_NAME, exact: true }).click();
    await page.waitForURL(new RegExp(`/catalog/${COUNTRY_SLUG}$`), { timeout: 15_000 });

    // ── Страна: «регионы первичны» — секция «Города и регионы» главная,
    //    «Периоды выпуска» скрыта (годы живут внутри региона: ?region=X). ──
    await expect(page.getByRole('heading', { name: 'Города и регионы' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Периоды выпуска' })).toHaveCount(0);
    // Ссылку на регион рендерят два места: дерево сайдбара (CatalogTree, гидратируется
    // асинхронно — до него совпадение было одно) и карточка в контенте. Карточку
    // отличается бейджем счётчика типов («Количество типов в регионе») — кликаем её,
    // иначе strict mode violation после появления дерева.
    await page
      .getByRole('link', { name: new RegExp(`${REGION}.*Количество типов в регионе`) })
      .click();
    await page.waitForURL(new RegExp(`/catalog/${COUNTRY_SLUG}\\?region=`), { timeout: 15_000 });

    // ── Регион: периоды этого региона → клик по периоду ──
    await expect(
      page.getByRole('heading', { name: new RegExp(`Периоды выпуска — ${REGION}`) }),
    ).toBeVisible();
    await page.getByRole('link', { name: new RegExp(PERIOD_TITLE) }).click();
    await page.waitForURL(new RegExp(`/catalog/${COUNTRY_SLUG}/\\d+$`), { timeout: 15_000 });

    // ── Период: карточка типа (PlateCard, h3 = локализованная категория) → клик ──
    await expect(page.getByRole('heading', { name: CATEGORY_NAME, exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('heading', { name: CATEGORY_NAME, exact: true }).click();
    await page.waitForURL(new RegExp(`/plates/${TYPE_SLUG}$`), { timeout: 15_000 });

    // ── Витрина /plates/<slug> ──
    // h1 = «категория · период» (i18n-sweep: slug/регион в заголовке не показываем).
    await expect(
      page.getByRole('heading', { level: 1, name: `${CATEGORY_NAME} · ${PERIOD_TITLE}` }),
    ).toBeVisible();

    // Эталон-блок: референс-фото не загружено → плейсхолдер.
    await expect(page.getByText('Фото эталона пока не загружено')).toBeVisible();

    // Редкость: тип создан без оценки → бейдж «Не оценён».
    await expect(page.getByText('Не оценён', { exact: true })).toBeVisible();

    // Табы витрины: «У кого есть / Хочу купить / Продают».
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toContainText('У кого есть');
    await expect(tabs.nth(1)).toContainText('Хочу купить');
    await expect(tabs.nth(2)).toContainText('Продают');
    // Панели рендерятся все сразу (v-show): owners активна по умолчанию и пуста.
    await expect(page.getByText('Пока никого').first()).toBeVisible();
    // Переключение таба.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');

    // Действия гостя — АКТИВНЫЕ кнопки: авторизация спрашивается при попытке
    // взаимодействия (28.12): клик → /login?redirect=<витрина>. Ярлыки —
    // переопределяемые в /admin/i18n, проверяем структуру (4 кнопки), не тексты.
    const guestActions = page.getByTestId('plate-actions').getByRole('button');
    await expect(guestActions).toHaveCount(4);
    await guestActions.first().click();
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    expect(new URL(page.url()).searchParams.get('redirect')).toContain('/plates/');
    await expect(page.getByPlaceholder('admin')).toBeVisible();
  });

  test('фильтр каталога: категория → «Показать» → query меняется, выдача типов', async ({ page }) => {
    await page.goto(`${BASE_URL}/catalog?e2e=${uniq}`);

    // Ждём гидратацию (ClientOnly-ссылка хедера только на клиенте): до неё
    // v-model панели фильтров не привязан, выбор затрётся при монтировании
    // (vModelSelect) и apply() уйдёт с пустым query.
    await expect(page.getByRole('link', { name: 'Регистрация', exact: true })).toBeVisible({ timeout: 15_000 });

    // Панель фильтров: выбираем нашу уникальную категорию и применяем.
    const categorySelect = page.locator('#flt-category');
    await expect(categorySelect).toBeVisible({ timeout: 15_000 });
    await categorySelect.selectOption(CATEGORY_SLUG);
    await page.getByRole('button', { name: 'Показать', exact: true }).click();

    // Состояние фильтра — в URL-query (CatalogFilters.apply, SSR-дружественно).
    await page.waitForURL(/[?&]category=/, { timeout: 15_000 });

    // Режим выдачи типов: «Результаты поиска» + наша карточка типа.
    await expect(page.getByRole('heading', { name: /Результаты поиска/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: CATEGORY_NAME, exact: true })).toBeVisible();
    // Rarity-бейдж на карточке: тип без оценки → «Не оценён».
    await expect(page.getByText('Не оценён', { exact: true })).toBeVisible();
  });
});