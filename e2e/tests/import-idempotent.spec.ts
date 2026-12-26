import { test, expect } from '@playwright/test';
import axios from 'axios';

// API-стиль. Задача 04, AC-11: повторный запуск импорта не создаёт
// дубликатов (идемпотентный upsert по sourceRef).
//
// Источник — локальная HTML-фикстура (адаптер 'fixture': читает файл с
// диска через wlp-parser, без HTTP): apps/backend/test/fixtures/wlp-sample.html
// → world/EU_RUSS.html. Прогон детерминирован, внешняя сеть не нужна.
//
// ВАЖНО: фикстура пишет ФИКСИРОВАННЫЕ слаги страны russia, поэтому данные
// от предыдущих прогонов могут уже лежать в dev-БД. Идемпотентность
// проверяется ОТНОСИТЕЛЬНО базовой линии ДО первого apply: второй apply
// ничего не создаёт и набор типов не растёт.
//
// После правок backend нужен перезапуск слота (npm run dev:backend:log)
// — новый адаптер подхватывается только при рестарте.

// ──Helpers ─────────────────────────────────────────────────────────

let adminTokenCache: string | null = null;
async function adminToken(): Promise<string> {
  if (!adminTokenCache) {
    const res = await axios.post(`${process.env.E2E_API_URL || 'http://localhost:3001/api'}/auth/login`, {
      login: 'admin',
      password: 'admin123',
    });
    adminTokenCache = res.data.access_token;
  }
  return adminTokenCache!;
}

const API_URL = process.env.E2E_API_URL || 'http://localhost:3001/api';

interface JobStats {
  created: number;
  updated: number;
  unchanged: number;
  errors: string[];
}

function statsOf(job: { statsJsonb: Record<string, unknown> | null }): JobStats {
  const s = job.statsJsonb ?? {};
  return {
    created: Number(s.created ?? -1),
    updated: Number(s.updated ?? -1),
    unchanged: Number(s.unchanged ?? -1),
    errors: Array.isArray(s.errors) ? (s.errors as string[]) : [],
  };
}

async function waitJobFinished(jobId: number, timeoutMs = 60_000) {
  const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
  const deadline = Date.now() + timeoutMs;
  let job: { status: string; statsJsonb: Record<string, unknown> | null } = {
    status: 'queued',
    statsJsonb: null,
  };
  while (Date.now() < deadline) {
    job = (await axios.get(`${API_URL}/import/jobs/${jobId}`, h)).data;
    if (job.status === 'done' || job.status === 'failed') return job;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Джоба #${jobId} не завершилась за ${timeoutMs} мс`);
}

/** Счётчик+id типов страны (country='russia' принимает slug или id). */
async function typesOfCountry(country: string) {
  const res = await axios.get(`${API_URL}/catalog/types`, {
    params: { country, limit: 100 },
  });
  return { total: Number(res.data.total), ids: new Set<number>(res.data.items.map((t: { id: number }) => t.id)) };
}

/** Страна по slug: { id, periodIds } или null, если её ещё нет (404). */
async function countryInfo(slug: string) {
  const res = await axios
    .get(`${API_URL}/catalog/countries/${slug}`)
    .then((r) => r.data as { country: { id: number }; periods: Array<{ id: number }> })
    .catch((e: unknown) => {
      const status = (e as { response?: { status?: number } }).response?.status;
      if (status === 404) return null;
      throw e;
    });
  return res ? { id: res.country.id, periodIds: new Set(res.periods.map((p) => p.id)) } : null;
}

// ──AC-11: идемпотентность apply ────────────────────────────────────

test.describe('import: идемпотентность apply (AC-11)', () => {
  test('повторный apply того же источника не создаёт дубликатов', async () => {
    // Два apply по ~2с поллинга очереди + запас; дефолтный таймаут Playwright (30с) тесен.
    test.setTimeout(120_000);
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const uniq = `e2e-idem${Date.now()}`;
    const fixtureUrl = `file://${process.cwd()}/apps/backend/test/fixtures/wlp-sample.html`;
    let sourceId: number | undefined;

    // Базовая линия ДО импорта: страна могла остаться от прошлых прогонов.
    const preCountry = await countryInfo('russia');
    const preTypes = await typesOfCountry('russia');

    try {
      // Источник на локальной фикстуре (адаптер 'fixture' читает файл, без HTTP).
      const src = await axios.post(
        `${API_URL}/import/sources`,
        {
          name: `E2E idempotent ${uniq}`,
          url: fixtureUrl,
          adapter: 'fixture',
          enabled: true,
        },
        h,
      );
      sourceId = src.data.id;

      // Apply #1: что угодно (создание или обновление существующих) — фиксируем счётчики.
      const job1 = await axios.post(`${API_URL}/import/jobs`, { source_id: sourceId, mode: 'apply' }, h);
      expect(job1.status).toBe(202);
      const done1 = await waitJobFinished(job1.data.id);
      expect(done1.status).toBe('done');
      const s1 = statsOf(done1);
      expect(s1.errors).toEqual([]); // фикстура детерминирована, ошибок быть не должно
      const total1 = (await typesOfCountry('russia')).total;
      // Набор вырос ровно на созданные записи (без дублей поверх существующих).
      expect(total1).toBe(preTypes.total + s1.created);

      // Apply #2 того же источника — upsert по sourceRef, дубликатов нет.
      const job2 = await axios.post(`${API_URL}/import/jobs`, { source_id: sourceId, mode: 'apply' }, h);
      expect(job2.status).toBe(202);
      const done2 = await waitJobFinished(job2.data.id);
      expect(done2.status).toBe('done');
      const s2 = statsOf(done2);
      expect(s2.errors).toEqual([]);
      expect(s2.created).toBe(0); // всё уже существует — ничего не создано
      expect((await typesOfCountry('russia')).total).toBe(total1); // набор не вырос
      // Каждый тип зафиксирован ровно один раз: второй прогон укладывает все
      // записи в updated/unchanged. Если страна была в БД до теста (created1=0),
      // это в точности формулировка AC-11: updated2 + unchanged2 === updated1.
      expect(s2.updated + s2.unchanged).toBe(s1.created + s1.updated + s1.unchanged);
    } finally {
      // Очистка в обратном порядке FK: типы → периоды → страна (миграция
      // AddDomainSchema: FK_plate_type_period, FK_period_country без cascade).
      // Удаляем только то, чего не было в базовой линии, — чужие данные не трогаем.
      try {
        const nowTypes = await typesOfCountry('russia');
        for (const id of nowTypes.ids) {
          if (!preTypes.ids.has(id)) {
            await axios.delete(`${API_URL}/catalog/types/${id}`, h).catch(() => {});
          }
        }
        const nowCountry = await countryInfo('russia');
        if (nowCountry) {
          for (const pid of nowCountry.periodIds) {
            if (!preCountry?.periodIds.has(pid)) {
              await axios.delete(`${API_URL}/catalog/periods/${pid}`, h).catch(() => {});
            }
          }
          // Страну удаляем, только если создали её мы (её не было до теста);
          // предсуществующую страну не трогаем — на ней могли быть чужие данные.
          if (!preCountry) {
            await axios.delete(`${API_URL}/catalog/countries/${nowCountry.id}`, h).catch(() => {});
          }
        }
      } catch {
        // каталог недоступен — очистка пропущена
      }
      // Источник: на нём висят джобы этого прогона (FK_ij_source, каскада нет),
      // API удаления джоб нет — DELETE, скорее всего, вернёт 400; чистим максимум.
      if (sourceId) await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
    }
  });
});