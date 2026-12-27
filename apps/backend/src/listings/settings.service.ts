import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppSettingEntity } from '../settings/entities/app-setting.entity';

const KEY_RATE_USD_MANUAL = 'rate_usd_manual';
const KEY_RATE_EUR_MANUAL = 'rate_eur_manual';
const KEY_RATE_MARGIN_PERCENT = 'rate_margin_percent';
const DEFAULT_MARGIN_PERCENT = 10;

export interface RateSettings {
  rateUsdManual: number | null;
  rateEurManual: number | null;
  rateMarginPercent: number;
}

/**
 * Сервис настроек курсов (задача 06):
 * - Чтение/запись rate_usd_manual, rate_eur_manual, rate_margin_percent из app_settings
 * - Ручной курс приоритетнее ЦБ
 * - Процент маржи применяется всегда
 * - Изменения в БД — без перезапуска
 */
@Injectable()
export class SettingsService {
  constructor(
    @InjectRepository(AppSettingEntity)
    private readonly settingsRepo: Repository<AppSettingEntity>,
  ) {}

  /** Получить все настройки курсов. */
  async getRateSettings(): Promise<RateSettings> {
    const [usdRow, eurRow, marginRow] = await Promise.all([
      this.settingsRepo.findOne({ where: { key: KEY_RATE_USD_MANUAL } }),
      this.settingsRepo.findOne({ where: { key: KEY_RATE_EUR_MANUAL } }),
      this.settingsRepo.findOne({ where: { key: KEY_RATE_MARGIN_PERCENT } }),
    ]);

    return {
      rateUsdManual: this.toPositive(usdRow?.value),
      rateEurManual: this.toPositive(eurRow?.value),
      rateMarginPercent: this.toMargin(marginRow?.value),
    };
  }

  /** Обновить настройки курсов (admin). */
  async updateRateSettings(
    updates: Partial<{ rateUsdManual: number | null; rateEurManual: number | null; rateMarginPercent: number }>,
    updatedBy: number,
  ): Promise<RateSettings> {
    if (updates.rateUsdManual !== undefined) {
      await this.upsertSetting(KEY_RATE_USD_MANUAL, updates.rateUsdManual, updatedBy);
    }
    if (updates.rateEurManual !== undefined) {
      await this.upsertSetting(KEY_RATE_EUR_MANUAL, updates.rateEurManual, updatedBy);
    }
    if (updates.rateMarginPercent !== undefined) {
      await this.upsertSetting(KEY_RATE_MARGIN_PERCENT, updates.rateMarginPercent, updatedBy);
    }

    return this.getRateSettings();
  }

  /** Upsert настройки. */
  private async upsertSetting(key: string, value: unknown, updatedBy: number): Promise<void> {
    // value NOT NULL в БД; null = сброс override → строка настройки удаляется (отсутствие = автокурс)
    if (value == null) {
      const row = await this.settingsRepo.findOne({ where: { key } });
      if (row) await this.settingsRepo.remove(row);
      return;
    }
    let row = await this.settingsRepo.findOne({ where: { key } });
    if (!row) {
      row = this.settingsRepo.create({ key, value, updatedBy });
    }
    row.value = value;
    row.updatedBy = updatedBy;
    await this.settingsRepo.save(row);
  }

  /** Положительное число из значения настройки; null/0/мусор → null (override сброшен). */
  private toPositive(value: unknown): number | null {
    if (value == null) return null;
    const n = Number(value);
    return isFinite(n) && n > 0 ? n : null;
  }

  /** Процент маржи; мусор → дефолт 10. */
  private toMargin(value: unknown): number {
    if (value == null) return DEFAULT_MARGIN_PERCENT;
    const n = Number(value);
    return isFinite(n) && n >= 0 ? n : DEFAULT_MARGIN_PERCENT;
  }
}