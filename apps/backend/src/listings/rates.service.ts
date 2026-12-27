import { Injectable } from '@nestjs/common';
import { CbrService } from './cbr.service';
import { SettingsService } from './settings.service';

/**
 * Эффективные курсы (задача 06, архитектура §5.3):
 * эффективный_курс = (курс_админа | курс_ЦБ) × (1 + margin%/100), округление вверх до 2 знаков.
 * Ручной курс админа перекрывает автокурс ЦБ; если Neither задан и ЦБ недоступен — null
 * (фронт показывает только RUB). Конвертация: price_rub / эффективный_курс (тоже вверх).
 */
export interface CurrentRates {
  /** Эффективный курс USD (RUB за 1 USD); null — курс недоступен. */
  usd: number | null;
  /** Эффективный курс EUR (RUB за 1 EUR); null — курс недоступен. */
  eur: number | null;
  /** Когда обновлялся кэш ЦБ; null — кэша нет. */
  updatedAt: Date | null;
  /** Процент маржи, применённый к курсам. */
  marginPercent: number;
}

@Injectable()
export class RatesService {
  constructor(
    private readonly cbr: CbrService,
    private readonly settings: SettingsService,
  ) {}

  /** GET /api/rates/current — публично, из кэша (ЦБ не дёргается на каждый запрос). */
  async getCurrentRates(): Promise<CurrentRates> {
    const [cbrRates, settings] = await Promise.all([
      this.cbr.getRates(),
      this.settings.getRateSettings(),
    ]);
    const marginFactor = 1 + settings.rateMarginPercent / 100;

    return {
      usd: this.effective(settings.rateUsdManual, cbrRates?.usd ?? null, marginFactor),
      eur: this.effective(settings.rateEurManual, cbrRates?.eur ?? null, marginFactor),
      updatedAt: cbrRates?.updatedAt ?? null,
      marginPercent: settings.rateMarginPercent,
    };
  }

  /**
   * Конвертация цены RUB → валюта витрины (архитектура §5.3):
   * price_currency = price_rub / эффективный_курс, округление вверх до 2 знаков.
   * Курс недоступен (null) → null (фронт показывает только RUB).
   */
  async convertRubTo(priceRub: number, currency: 'usd' | 'eur'): Promise<number | null> {
    const rates = await this.getCurrentRates();
    const rate = currency === 'usd' ? rates.usd : rates.eur;
    if (rate == null || rate <= 0) return null;
    return roundUp2(priceRub / rate);
  }

  /** Приоритет: ручной курс админа > автокурс ЦБ; margin применяется всегда. */
  private effective(manual: number | null, auto: number | null, marginFactor: number): number | null {
    const base = manual ?? auto;
    return base == null ? null : roundUp2(base * marginFactor);
  }
}

/**
 * Округление вверх до 2 знаков (копеек).
 * shortcut: сначала округление до 6 знаков — защита от float-погрешностей
 * (90×1.1 = 99.00000000000001, наивный ceil дал бы 99.01 вместо 99.00).
 */
function roundUp2(value: number): number {
  return Math.ceil(Number((value * 100).toFixed(6))) / 100;
}