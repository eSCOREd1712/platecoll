import { test, expect } from '@playwright/test';
import axios from 'axios';

// API-стиль. Задача 04, AC-11: повторный запуск импорта не создаёт
// дубликатов (идемпотентный upsert по (country, period, type_title) + sourceRef).
//
// ПОЧЕМУ ПРОГОН ЗАСКАПНУТ (it.skip):
// Идемпотентность проверяется только на реальных записях, которые создаёт
// адаптер. В текущем коде (apps/backend/src/import/import-runner.service.ts):
//   - worldlicenseplates — требует реального HTTP к внешнему сайту (запрещено
//     для e2e: нет детерминированных фикстур, 외부 сеть недоступна/блокируема);
//   - avtonomer / francoplaque — stub-адаптеры, возвращают пустой результат
//     (0 стран, 0 типов) → apply→apply тривиально «идемпотентен», но ничего
//     не проверяет;
//   - adapter='custom' есть в DTO (IMPORT_ADAPTERS), но НЕ зарегистрирован в
//     реестре рантайма → джоба падает с «адаптер не реализован».
// Т.е. по API без внешней сети idempotency-прогон недостижим.
//
// TODO (минимальная правка, которую нужно сделать в ImportModule, чтобы
// разблокировать этот тест — оценка ~30 строк):
//   1. Добавить в apps/backend/src/import/adapters/ файл fixture.adapter.ts:
//      адаптер с именем 'fixture', который читает локальный HTML-файл
//      (путь из source.url вида file:///… или из params scope) и прогоняет
//      его через тот же wlp-parser (parseIndexLinks/parseCountryPage),
//      не делая никакого HTTP.
//   2. Зарегистрировать его в ImportRunnerService.adapters:
//      ['fixture', new FixtureAdapter()] (1 строка).
//   3. В фикстурах e2e положить research-HTML (docs/research/) и создать
//      источник с adapter='fixture', url=file://<путь к фикстуре>.
//   4. Раскомментировать тест ниже: apply → apply → сравнить count типов
//      по sourceRef (должен остаться 1 набор, updated вместо created).
// После правки backend нужно перезапустить (npm run dev:backend:log) —
// новый адаптер подхватится только при рестарте слота.
const FIXTURE_ADAPTER_READY = false; // → true после реализации TODO выше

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
  test.skip(
    !FIXTURE_ADAPTER_READY,
    'AC-11 требует фикстурного адаптера (fixture.adapter.ts в ImportModule): ' +
      'без него apply-прогон либо трогает внешнюю сеть (worldlicenseplates), ' +
      'либо пишет 0 записей (stub). См. TODO в шапке файла.',
  );
  test('повторный apply того же источника не создаёт дубликатов', async () => {
    const h = { headers: { Authorization: `Bearer ${await adminToken()}` } };
    const uniq = `e2e-idem${Date.now()}`;
    let sourceId: number | undefined;
    try {
      // Источник на локальной фикстуре (адаптер 'fixture' читает файл, без HTTP).
      const src = await axios.post(
        `${API_URL}/import/sources`,
        {
          name: `E2E idempotent ${uniq}`,
          url: `file://${process.cwd()}/docs/research/e2e-fixture-idx.html`,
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

      // Публичный каталог: те же записи, без дублей (count по sourceRef-суффиксу).
      const types = await axios.get(`${API_URL}/catalog/types`, { params: { q: uniq } });
      const slugs = types.data.items.map((t: { slug: string }) => t.slug);
      expect(new Set(slugs).size).toBe(slugs.length); // дубликатов slug нет
    } finally {
      if (sourceId) await axios.delete(`${API_URL}/import/sources/${sourceId}`, h).catch(() => {});
    }
  });
});