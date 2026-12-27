import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppSettingEntity } from '../settings/entities/app-setting.entity';

const CBR_URL = 'https://www.cbr-xml-daily.ru/daily_json.js';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 часа
const CACHE_KEY_USD = 'rate_usd_cbr';
const CACHE_KEY_EUR = 'rate_eur_cbr';
const CACHE_KEY_TS = 'rate_cbr_updated_at';

interface CbrRateCache {
  usd: number;
  eur: number;
  updatedAt: Date;
}

/**
 * Сервис курсов ЦБ РФ (задача 06):
 * - Fetch курсов USD/EUR с API ЦБ РФ (cbr-xml-daily.ru)
 * - Кэш 24ч в app_settings (диск) + in-memory (быстрый доступ)
 * - Fallback на последний кэш при недоступности ЦБ
 * - НЕ дёргать ЦБ на каждый запрос — из кэша
 */
@Injectable()
export class CbrService {
  private readonly logger = new Logger(CbrService.name);
  private memoryCache: CbrRateCache | null = null;

  constructor(
    @InjectRepository(AppSettingEntity)
    private readonly settingsRepo: Repository<AppSettingEntity>,
  ) {}

  /**
   * Получить актуальные курсы USD/EUR (кэш 24ч; ЦБ не дёргается на каждый запрос).
   * При недоступности ЦБ — fallback на последний кэш (даже протухший).
   * Возвращает null, если кэша нет и ЦБ недоступен (ручной override при этом работает —
   * см. RatesService).
   */
  async getRates(): Promise<{ usd: number; eur: number; updatedAt: Date } | null> {
    // 1. In-memory cache (быстрый путь)
    if (this.memoryCache && this.isCacheValid(this.memoryCache.updatedAt)) {
      return this.memoryCache;
    }

    // 2. DB cache (диск, переживает рестарты и оба слота blue/green)
    const dbCache = await this.loadDbCache();
    if (dbCache && this.isCacheValid(dbCache.updatedAt)) {
      this.memoryCache = dbCache;
      return dbCache;
    }

    // 3. Fetch с ЦБ (только если кэш протух или отсутствует)
    try {
      const fresh = await this.fetchFromCbr();
      await this.saveDbCache(fresh);
      this.memoryCache = fresh;
      return fresh;
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      this.logger.warn(`ЦБ недоступен, использую последний кэш: ${message}`);
      // Fallback: последний кэш (даже если протух); нет кэша — null.
      return dbCache;
    }
  }

  /** Загрузить кэш из app_settings. */
  private async loadDbCache(): Promise<CbrRateCache | null> {
    const [usdRow, eurRow, tsRow] = await Promise.all([
      this.settingsRepo.findOne({ where: { key: CACHE_KEY_USD } }),
      this.settingsRepo.findOne({ where: { key: CACHE_KEY_EUR } }),
      this.settingsRepo.findOne({ where: { key: CACHE_KEY_TS } }),
    ]);

    if (!usdRow || !eurRow || !tsRow) return null;

    const usd = Number(usdRow.value);
    const eur = Number(eurRow.value);
    const updatedAt = new Date(tsRow.value as string);

    if (!isFinite(usd) || !isFinite(eur) || isNaN(updatedAt.getTime())) {
      return null;
    }

    return { usd, eur, updatedAt };
  }

  /** Сохранить кэш в app_settings. */
  private async saveDbCache(rates: CbrRateCache): Promise<void> {
    const now = new Date().toISOString();
    await Promise.all([
      this.upsertSetting(CACHE_KEY_USD, rates.usd),
      this.upsertSetting(CACHE_KEY_EUR, rates.eur),
      this.upsertSetting(CACHE_KEY_TS, now),
    ]);
  }

  /** Upsert настройки (key-value). */
  private async upsertSetting(key: string, value: unknown): Promise<void> {
    let row = await this.settingsRepo.findOne({ where: { key } });
    if (!row) {
      row = this.settingsRepo.create({ key, value, updatedBy: null });
    }
    row.value = value;
    await this.settingsRepo.save(row);
  }

  /** Проверить валидность кэша (не протух ли). */
  private isCacheValid(updatedAt: Date): boolean {
    return Date.now() - updatedAt.getTime() < CACHE_TTL_MS;
  }

  /** Fetch курсов с API ЦБ РФ. */
  private async fetchFromCbr(): Promise<CbrRateCache> {
    const response = await fetch(CBR_URL, {
      signal: AbortSignal.timeout(15000), // таймаут 15с
    });

    if (!response.ok) {
      throw new Error(`ЦБ API вернул ${response.status}`);
    }

    const data = await response.json();
    const usd = data?.Valute?.USD?.Value;
    const eur = data?.Valute?.EUR?.Value;

    if (!isFinite(usd) || !isFinite(eur) || usd <= 0 || eur <= 0) {
      throw new Error('ЦБ API вернул некорректные курсы');
    }

    return {
      usd: Number(usd),
      eur: Number(eur),
      updatedAt: new Date(),
    };
  }
}