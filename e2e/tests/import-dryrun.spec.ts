import { test, expect } from '@playwright/test';
import axios from 'axios';

// API-стиль (как catalog.spec.ts). Задача 04, AC-13: dry-run — отчёт
// (доступность, страницы, новые/изменённые записи, ошибки) БЕЗ изменения
// данных; явный код запуска (202) + GET статуса; запуск по несуществующему
// источнику → 400/404.
//
// НИКАКОГО реального HTTP к внешним сайтам: для dry-run-прогона используется
// stub-адаптер (avtonomer/francoplaque — не трогает сеть) и заведомо
// нерезолвящийся host (.invalid) для проверки пути «ошибка доступа в отчёте».
const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';

const uniq = `e2edry${Date.now()}`;

// ──Helpers ─────────────────────────────────────────────────────────

async function statusOf(promise: Promise<unknown>): Promise<number> {
  try {
    const res = (await promise) as { status?: number };
    return res?.status ?? 200;
  } catch (e: unknown) {
    const err = e as { response?: { status?: number } };
    return err?.response?.status ?? -1;
  }
}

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

const adminHeaders = async () => ({
  headers: { Authorization: `Bearer ${await adminToken()}` },
});

interface JobData {
  id: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  mode: string;
  statsJsonb: Record<string, unknown> | null;
}

/** Ждём терминального статуса джобы (воркер слота опрашивает очередь ~2с). */
async function waitJobFinished(jobId: number, timeoutMs = 30_000): Promise<JobData> {
  const h = await adminHeaders();
  const deadline = Date.now() + timeoutMs;
  let job: JobData = { id: jobId, status: 'queued', mode: 'dry_run', statsJsonb: null };
  while (Date.now() < deadline) {
    job = (await axios.get(`${API_URL}/import/jobs/${jobId}`, h)).data;
    if (job.status === 'done' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Джоба #${jobId} не завершилась за ${timeoutMs} мс (status=${job.status})`);
}

// ──AC-13: dry-run ──────────────────────────────────────────────────

test.describe('import: dry-run (AC-13)', () => {
  test('POST /jobs dry_run → 202 + jobId; статус queued→done; отчёт без записей в каталоге', async () => {
    const h = await adminHeaders();
    let sourceId: number | undefined;
    let countryId: number | undefined;
    try {
      // Источник со stub-адаптером: прогон не делает реального HTTP.
      const src = await axios.post(
        `${API_URL}/import/sources`,
        {
          name: `E2E dry-run ${uniq}`,
          url: `https://e2e-dryrun-${uniq}.example.org`,
          adapter: 'avtonomer',
          enabled: true,
        },
        h,
      );
      sourceId = src.data.id;

      // Тестовая страна в каталоге — чтобы проверить «ноль записей после dry-run».
      const country = await axios.post(
        `${API_URL}/catalog/countries`,
        { nameRu: `Страна dry-run ${uniq}`, slug: `e2e-country-dry-${uniq}`, continent: 'eu', status: 'current' },
        h,
      );
      countryId = country.data.id;

      // Запуск → явный код 202 + jobId.
      const jobRes = await axios.post(
        `${API_URL}/import/jobs`,
        { source_id: sourceId, scope: 'all', mode: 'dry_run' },
        h,
      );
      expect(jobRes.status).toBe(202);
      expect(typeof jobRes.data.id).toBe('number');
      expect(['queued', 'running']).toContain(jobRes.data.status);

      // GET статуса до завершения —queued/running (или уже финальный, если воркер быстрый).
      const early = (await axios.get(`${API_URL}/import/jobs/${jobRes.data.id}`, h)).data;
      expect(['queued', 'running', 'done', 'failed']).toContain(early.status);

      // Итог: джоба завершилась, отчёт содержит поля dry-run.
      const job = await waitJobFinished(jobRes.data.id);
      expect(job.status).toBe('done');
      expect(job.mode).toBe('dry_run');
      const stats = job.statsJsonb ?? {};
      expect(stats.mode).toBe('dry_run');
      expect(typeof stats.pagesFetched).toBe('number');
      expect(Array.isArray(stats.errors)).toBe(true);
      // Отчёт: новые/существующие записи и страны посчитаны (stub → 0).
      expect(stats.newRecords).toBe(0);
      expect(stats.existingRecords).toBe(0);

      // НОЛЬ записей в каталоге после dry-run: тестовая страна видна (создана
      // вручную), но ничего с uniq-суффиксом dry-run-импорта не появилось.
      const countries = await axios.get(`${API_URL}/catalog/countries`);
      expect(countries.status).toBe(200);
      const e2eCountries = countries.data.filter(
        (c: { slug: string }) => c.slug.includes(uniq),
      );
      expect(e2eCountries.map((c: { slug: string }) => c.slug)).toEqual([
        `e2e-country-dry-${uniq}`,
      ]);
      // Ни одного типа с нашим суффиксом (dry-run ничего не записал).
      const types = await axios.get(`${API_URL}/catalog/types`, { params: { q: uniq } });
      expect(types.data.items).toHaveLength(0);
    } finally {
      if (countryId) await axios.delete(`${API_URL}/catalog/countries/${countryId}`, h).catch(() => {});
      if (sourceId) await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
    }
  });

  test('dry-run по источнику с недоступным host: отчёт содержит ошибку доступа, сервер жив', async () => {
    const h = await adminHeaders();
    let sourceId: number | undefined;
    try {
      // .invalid не резолвится никогда → safe-fetch откажет на DNS-резолве.
      // Реального HTTP к внешним сайтам нет.
      const src = await axios.post(
        `${API_URL}/import/sources`,
        {
          name: `E2E dry-run unreachable ${uniq}`,
          url: `https://e2e-unreachable-${uniq}.invalid`,
          adapter: 'worldlicenseplates',
          enabled: true,
        },
        h,
      );
      sourceId = src.data.id;

      const jobRes = await axios.post(
        `${API_URL}/import/jobs`,
        { source_id: sourceId, mode: 'dry_run' },
        h,
      );
      expect(jobRes.status).toBe(202);
      const job = await waitJobFinished(jobRes.data.id);
      // Недоступный индекс → джоба failed, но ошибка — в отчёте (stats.error),
      // а не падение рантайма; API после этого отвечает штатно.
      expect(job.status).toBe('failed');
      const error = String(job.statsJsonb?.error ?? '');
      expect(error).toMatch(/недоступен|whitelist|отказ|error/i);

      // Сервер жив: публичный каталог отвечает.
      const alive = await axios.get(`${API_URL}/catalog/countries`);
      expect(alive.status).toBe(200);
    } finally {
      if (sourceId) await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
    }
  });

  test('запуск по несуществующему источнику → 404; без source_id → 400', async () => {
    const h = await adminHeaders();
    const notFound = await statusOf(
      axios.post(`${API_URL}/import/jobs`, { source_id: 999_999_999, mode: 'dry_run' }, h),
    );
    expect([400, 404]).toContain(notFound); // контракт: 404 (NotFoundException)

    const noSource = await statusOf(
      axios.post(`${API_URL}/import/jobs`, { mode: 'dry_run' }, h),
    );
    expect(noSource).toBe(400);

    // GET статуса несуществующей джобы → 404.
    const noJob = await statusOf(axios.get(`${API_URL}/import/jobs/999_999_999`, h));
    expect(noJob).toBe(404);
  });
});