import { afterEach, describe, expect, it, vi } from 'vitest';
import { CbrService } from '../../src/listings/cbr.service';
import { SettingsService } from '../../src/listings/settings.service';
import { RatesService } from '../../src/listings/rates.service';
import type { CbrService as CbrSvcT } from '../../src/listings/cbr.service';
import type { SettingsService as SettingsSvcT } from '../../src/listings/settings.service';

/**
 * Unit-тесты курсов валют (задача 06): кэш ЦБ 24ч + fallback при недоступности,
 * приоритет ручного override, маржа %, округление вверх, конвертация RUB→USD/EUR.
 * Сеть не дёргаем — мок global.fetch; БД не дёргаем — мок-репозитории.
 */

// Моки репозиториев в unit-тестах — on-the-fly any-объекты без полной типизации TypeORM.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRepo = any;

/** Репозиторий app_settings с заданными значениями по ключам (кэш ЦБ / настройки). */
function settingsRepo(initial: Record<string, unknown> = {}): AnyRepo {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    store,
    findOne: vi.fn(async ({ where }: { where: { key: string } }) =>
      store.has(where.key) ? { key: where.key, value: store.get(where.key) } : null,
    ),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (row: { key: string; value: unknown }) => {
      store.set(row.key, row.value);
      return row;
    }),
    remove: vi.fn(async (row: { key: string }) => {
      store.delete(row.key);
      return row;
    }),
  };
}

/** Мок успешного ответа ЦБ (daily_json.js). */
function mockFetchOk(payload: unknown) {
  return vi.fn(async () => ({ ok: true, status: 200, json: async () => payload }));
}

const CBR_PAYLOAD = { Valute: { USD: { Value: 90.5 }, EUR: { Value: 100.25 } } };
const HOUR = 3600 * 1000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('CbrService (мок fetch, кэш 24ч)', () => {
  it('нет кэша →fetch с ЦБ, курсы сохраняются в app_settings', async () => {
    const repo = settingsRepo();
    const fetchMock = mockFetchOk(CBR_PAYLOAD);
    vi.stubGlobal('fetch', fetchMock);

    const svc = new CbrService(repo);
    const rates = await svc.getRates();

    expect(rates).toMatchObject({ usd: 90.5, eur: 100.25 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Кэш записан: курсы + timestamp.
    expect(repo.store.get('rate_usd_cbr')).toBe(90.5);
    expect(repo.store.get('rate_eur_cbr')).toBe(100.25);
    expect(repo.store.get('rate_cbr_updated_at')).toBeTruthy();
  });

  it('свежий кэш (<24ч) → ЦБ не дёргается', async () => {
    const repo = settingsRepo({
      rate_usd_cbr: 90,
      rate_eur_cbr: 100,
      rate_cbr_updated_at: new Date(Date.now() - HOUR).toISOString(),
    });
    const fetchMock = mockFetchOk(CBR_PAYLOAD);
    vi.stubGlobal('fetch', fetchMock);

    const svc = new CbrService(repo);
    const rates = await svc.getRates();

    expect(rates).toMatchObject({ usd: 90, eur: 100 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ЦБ недоступен → fallback на последний кэш (даже протухший)', async () => {
    const staleTs = new Date(Date.now() - 48 * HOUR).toISOString();
    const repo = settingsRepo({
      rate_usd_cbr: 88,
      rate_eur_cbr: 99,
      rate_cbr_updated_at: staleTs,
    });
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ETIMEDOUT');
    }));

    const svc = new CbrService(repo);
    await expect(svc.getRates()).resolves.toMatchObject({ usd: 88, eur: 99 });
  });

  it('ЦБ недоступен и кэша нет → null (ручной override при этом работает)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('ETIMEDOUT');
    }));

    const svc = new CbrService(settingsRepo());
    await expect(svc.getRates()).resolves.toBeNull();
  });

  it('битый ответ ЦБ (нет Valute) → ошибка → fallback', async () => {
    const repo = settingsRepo({
      rate_usd_cbr: 88,
      rate_eur_cbr: 99,
      rate_cbr_updated_at: new Date(Date.now() - 48 * HOUR).toISOString(),
    });
    vi.stubGlobal('fetch', mockFetchOk({ Valute: {} }));

    const svc = new CbrService(repo);
    await expect(svc.getRates()).resolves.toMatchObject({ usd: 88, eur: 99 });
  });

  it('HTTP-ошибка ЦБ (503) → fallback на кэш', async () => {
    const repo = settingsRepo({
      rate_usd_cbr: 88,
      rate_eur_cbr: 99,
      rate_cbr_updated_at: new Date(Date.now() - 48 * HOUR).toISOString(),
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));

    const svc = new CbrService(repo);
    await expect(svc.getRates()).resolves.toMatchObject({ usd: 88, eur: 99 });
  });
});

describe('SettingsService (app_settings: ручной курс и %)', () => {
  it('пустые настройки → дефолт: margin 10, ручных курсов нет', async () => {
    const svc = new SettingsService(settingsRepo());
    await expect(svc.getRateSettings()).resolves.toEqual({
      rateUsdManual: null,
      rateEurManual: null,
      rateMarginPercent: 10,
    });
  });

  it('читает сохранённые значения', async () => {
    const repo = settingsRepo({ rate_usd_manual: 120.5, rate_eur_manual: '99.9', rate_margin_percent: 15 });
    const svc = new SettingsService(repo);
    await expect(svc.getRateSettings()).resolves.toEqual({
      rateUsdManual: 120.5,
      rateEurManual: 99.9,
      rateMarginPercent: 15,
    });
  });

  it('мусор в настройках → ручной курс null, margin по дефолту', async () => {
    const repo = settingsRepo({ rate_usd_manual: 'abc', rate_margin_percent: 'x' });
    const svc = new SettingsService(repo);
    await expect(svc.getRateSettings()).resolves.toEqual({
      rateUsdManual: null,
      rateEurManual: null,
      rateMarginPercent: 10,
    });
  });

  it('update: сохраняет с updatedBy; новый % применяется без перезапуска', async () => {
    const repo = settingsRepo();
    const svc = new SettingsService(repo);

    const updated = await svc.updateRateSettings({ rateUsdManual: 95, rateMarginPercent: 20 }, 7);
    expect(updated).toMatchObject({ rateUsdManual: 95, rateMarginPercent: 20 });
    expect(repo.store.get('rate_usd_manual')).toBe(95);
    // Повторное чтение отражает изменение (пересчёт без перезапуска).
    await expect(svc.getRateSettings()).resolves.toMatchObject({ rateUsdManual: 95, rateMarginPercent: 20 });
  });

  it('update(null) → override сброшен (снова автокурс ЦБ)', async () => {
    const repo = settingsRepo({ rate_usd_manual: 95 });
    const svc = new SettingsService(repo);

    await svc.updateRateSettings({ rateUsdManual: null }, 7);
    await expect(svc.getRateSettings()).resolves.toMatchObject({ rateUsdManual: null });
  });
});

describe('RatesService (эффективный курс и конвертация)', () => {
  function makeRates(cbrRates: unknown, settings: unknown) {
    const cbr = { getRates: vi.fn(async () => cbrRates) } as unknown as CbrSvcT;
    const settingsSvc = { getRateSettings: vi.fn(async () => settings) } as unknown as SettingsSvcT;
    return { svc: new RatesService(cbr, settingsSvc), cbr, settingsSvc };
  }

  const CBR = { usd: 90, eur: 100, updatedAt: new Date('2026-12-27T00:00:00Z') };

  it('эффективный курс = ЦБ × (1+margin%), округление вверх до 2 знаков', async () => {
    const { svc } = makeRates(CBR, { rateUsdManual: null, rateEurManual: null, rateMarginPercent: 10 });
    const rates = await svc.getCurrentRates();
    // 90×1.1 = 99.00000000000001 (float) — округление вверх даёт ровно 99, не 99.01.
    expect(rates.usd).toBe(99);
    expect(rates.eur).toBe(110);
    expect(rates.marginPercent).toBe(10);
  });

  it('ручной курс админа перекрывает автокурс ЦБ', async () => {
    const { svc } = makeRates(CBR, { rateUsdManual: 120, rateEurManual: null, rateMarginPercent: 10 });
    const rates = await svc.getCurrentRates();
    expect(rates.usd).toBe(132); // 120×1.1, игнорируем ЦБ 90
    expect(rates.eur).toBe(110); // EUR — по ЦБ
  });

  it('ЦБ недоступен + ручной override → курс считается по override', async () => {
    const { svc } = makeRates(null, { rateUsdManual: 120, rateEurManual: null, rateMarginPercent: 10 });
    const rates = await svc.getCurrentRates();
    expect(rates.usd).toBe(132);
    expect(rates.eur).toBeNull();
    expect(rates.updatedAt).toBeNull();
  });

  it('margin 0 → курс без наценки', async () => {
    const { svc } = makeRates(CBR, { rateUsdManual: null, rateEurManual: null, rateMarginPercent: 0 });
    const rates = await svc.getCurrentRates();
    expect(rates.usd).toBe(90);
  });

  it('админ изменил % → пересчёт без перезапуска', async () => {
    const settingsSvc = {
      getRateSettings: vi
        .fn()
        .mockResolvedValueOnce({ rateUsdManual: null, rateEurManual: null, rateMarginPercent: 10 })
        .mockResolvedValueOnce({ rateUsdManual: null, rateEurManual: null, rateMarginPercent: 20 }),
    } as unknown as SettingsSvcT;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cbr = { getRates: vi.fn(async () => CBR) } as any;
    const svc = new RatesService(cbr, settingsSvc);

    expect((await svc.getCurrentRates()).usd).toBe(99);
    expect((await svc.getCurrentRates()).usd).toBe(108); // 90×1.2
  });

  it('конвертация RUB→USD/EUR по эффективному курсу (мок курса), округление вверх', async () => {
    const { svc } = makeRates(CBR, { rateUsdManual: null, rateEurManual: null, rateMarginPercent: 0 });
    // Эффективный курс USD = 90 (margin 0): 100/90 = 1.111... → вверх 1.12.
    expect(await svc.convertRubTo(100, 'usd')).toBe(1.12);
    expect(await svc.convertRubTo(1000, 'usd')).toBe(11.12); // 11.111... → 11.12
    expect(await svc.convertRubTo(100, 'eur')).toBe(1); // 100/100 = 1 ровно
  });

  it('AC «продам»: RUB + USD/EUR = цена/(курс×1.1) при мок-курсе', async () => {
    // Курс ЦБ 100 RUB за $1, маржа 10% → эффективный 110; объявление 1100 RUB → $10.
    const { svc } = makeRates({ usd: 100, eur: 110, updatedAt: CBR.updatedAt }, {
      rateUsdManual: null,
      rateEurManual: null,
      rateMarginPercent: 10,
    });
    expect(await svc.convertRubTo(1100, 'usd')).toBe(10);
    expect(await svc.convertRubTo(1210, 'eur')).toBe(10);
  });

  it('курс недоступен → конвертация null (фронт покажет только RUB)', async () => {
    const { svc } = makeRates(null, { rateUsdManual: null, rateEurManual: null, rateMarginPercent: 10 });
    expect(await svc.convertRubTo(1000, 'usd')).toBeNull();
  });
});