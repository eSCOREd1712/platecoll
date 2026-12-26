import { test, expect } from '@playwright/test';
import axios from 'axios';

// API-стиль. Задача 04, AC-11: повторный запуск импорта не создаёт
// дубликатов (идемпотентный upsert по sourceRef).
//
// Источник — локальная HTML-фикстура (адаптер 'fixture': читает файл с
// диска через wlp-parser, без HTTP): apps/backend/test/fixtures/wlp-sample.html
// → world/EU_RUSS.html. Прогон детерминирован, внешняя сеть не нужна.
//
// ВАЖНО: после правок backend нужен перезапуск слота (npm run dev:backend:log)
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

async function waitJobFinished(jobId: number, timeoutMs = 30_000) {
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

// ──AC-11: идемпотентность apply ────────────────────────────────────

test.describe('import: идемпотентность apply (AC-11)', () => {
  test('повторный apply того же источника не создаёт дубликатов', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const uniq = `e2e-idem${Date.now()}`;
    const fixtureUrl = `file://${process.cwd()}/apps/backend/test/fixtures/wlp-sample.html`;
    let sourceId: number | undefined;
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

      // Первый apply.
      const job1 = await axios.post(
        `${API_URL}/import/jobs`,
        { source_id: sourceId, mode: 'apply' },
        h,
      );
      expect(job1.status).toBe(202);
      const done1 = await waitJobFinished(job1.data.id);
      expect(done1.status).toBe('done');
      const created1 = Number(done1.statsJsonb?.created ?? -1);
      expect(created1).toBeGreaterThan(0); // фикстура реально что-то написала

      // Второй apply того же источника — upsert по sourceRef, дубликатов нет.
      const job2 = await axios.post(
        `${API_URL}/import/jobs`,
        { source_id: sourceId, mode: 'apply' },
        h,
      );
      const done2 = await waitJobFinished(job2.data.id);
      expect(done2.status).toBe('done');
      expect(Number(done2.statsJsonb?.created ?? -1)).toBe(0); // всё уже существует
      expect(Number(done2.statsJsonb?.updated ?? 0) + Number(done2.statsJsonb?.unchanged ?? 0)).toBe(
        created1,
      );

      // Дубликатов нет: типы страны russia — уникальные slug, количество
      // совпадает с первым прогоном.
      const types = await axios.get(`${API_URL}/catalog/types`, {
        params: { country: 'russia' },
      });
      const slugs = types.data.items.map((t: { slug: string }) => t.slug);
      expect(new Set(slugs).size).toBe(slugs.length);
      expect(slugs.length).toBe(created1);
    } finally {
      // Очистка: созданные типы (иначе следующий прогон получит created=0)
      // и источник (источник может не удалиться — на нём висят джобы, FK).
      try {
        const types = await axios.get(`${API_URL}/catalog/types`, {
          params: { country: 'russia' },
        });
        for (const t of types.data.items as Array<{ id: number }>) {
          await axios.delete(`${API_URL}/catalog/types/${t.id}`, h).catch(() => {});
        }
      } catch {
        // каталог недоступен — очистка типов пропущена
      }
      if (sourceId) await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
    }
  });
});