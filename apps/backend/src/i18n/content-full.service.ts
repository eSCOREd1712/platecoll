import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CountryEntity } from '../catalog/entities/country.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { TranslationEntity } from './entities/translation.entity';

/**
 * Сущности вкладки «Контент справочников» /admin/i18n (задача A1).
 * entity='ui' сюда НЕ входит — у неё отдельная вкладка «Интерфейс».
 */
export const CONTENT_ENTITIES = ['country', 'period', 'plate_type', 'type_category'] as const;
export type ContentEntity = (typeof CONTENT_ENTITIES)[number];

/**
 * Строка content-full: RU-исходник (колонка сущности) + эффективный EN
 * (перевод source=any ?? базовый EN-источник). У period дополнительно
 * countryId — фронт фильтрует периоды по стране.
 */
export interface ContentFullRow {
  entityId: number;
  ru: string | null;
  en: string | null;
  /** Только period: FK → country.id. */
  countryId?: number;
}

/**
 * Базовый EN-источник plate_type — attrsJsonb.description (исходник каталога;
 * см. catalog.vue «Описание EN» и plates/[slug].vue). Types без описания → null.
 * attrsJsonb приходит объектом (PG jsonb) или JSON-строкой (simple-json/SQLite).
 */
function attrsDescription(attrs: PlateTypeEntity['attrsJsonb']): string | null {
  let value: unknown = attrs;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const description = (value as Record<string, unknown>).description;
  if (typeof description !== 'string') return null;
  const trimmed = description.trim();
  return trimmed || null;
}

/**
 * Предзаполнение вкладки «Контент справочников» /admin/i18n (задача A1):
 * ВСЕ записи сущности с обоими значениями — RU из колонок справочников и
 * эффективный EN (перевод из translation ?? базовый EN-источник: country→nameEn,
 * period→titleEn, type_category→nameEn, plate_type→attrsJsonb.description).
 *
 * Ручные EN-правки (source=manual) имеют приоритет над автопереводом и над
 * колонкой — это и есть «перевод ?? источник»; запись правки идёт через
 * PUT /api/i18n/content (TranslationService.setManual), здесь только чтение.
 */
@Injectable()
export class ContentFullService {
  constructor(
    @InjectRepository(TranslationEntity)
    private readonly translations: Repository<TranslationEntity>,
    @InjectRepository(CountryEntity)
    private readonly countries: Repository<CountryEntity>,
    @InjectRepository(PeriodEntity)
    private readonly periods: Repository<PeriodEntity>,
    @InjectRepository(TypeCategoryEntity)
    private readonly typeCategories: Repository<TypeCategoryEntity>,
    @InjectRepository(PlateTypeEntity)
    private readonly plateTypes: Repository<PlateTypeEntity>,
  ) {}

  /** Карта entityId→value переводов по сущности/языку/полю. */
  private async translationsByEntity(
    entity: ContentEntity,
    lang: string,
    field: string,
  ): Promise<Map<number, string>> {
    const rows = await this.translations.find({
      where: { entity, field, lang } as never,
    });
    const map = new Map<number, string>();
    for (const row of rows) map.set(row.entityId, row.value);
    return map;
  }

  /** Все записи сущности: RU-колонка + EN (перевод ?? базовый EN-источник). */
  async getContentFull(entity: ContentEntity): Promise<ContentFullRow[]> {
    switch (entity) {
      case 'country': {
        const [rows, translations] = await Promise.all([
          this.countries.find({ order: { id: 'ASC' } }),
          this.translationsByEntity('country', 'en', 'name'),
        ]);
        return rows.map((c) => ({
          entityId: c.id,
          ru: c.nameRu,
          en: translations.get(c.id) ?? c.nameEn,
        }));
      }
      case 'period': {
        const [rows, translations] = await Promise.all([
          this.periods.find({ order: { id: 'ASC' } }),
          this.translationsByEntity('period', 'en', 'title'),
        ]);
        return rows.map((p) => ({
          entityId: p.id,
          ru: p.titleRu,
          en: translations.get(p.id) ?? p.titleEn,
          countryId: p.countryId,
        }));
      }
      case 'type_category': {
        const [rows, translations] = await Promise.all([
          this.typeCategories.find({ order: { id: 'ASC' } }),
          this.translationsByEntity('type_category', 'en', 'name'),
        ]);
        return rows.map((c) => ({
          entityId: c.id,
          ru: c.nameRu,
          en: translations.get(c.id) ?? c.nameEn,
        }));
      }
      case 'plate_type': {
        // У plate_type нет RU-колонки: RU-описание живёт в translation lang=ru
        // (пилот массового перевода, задача 21/10); EN-источник — attrsJsonb.description.
        const [rows, ruTranslations, enTranslations] = await Promise.all([
          this.plateTypes.find({ order: { id: 'ASC' } }),
          this.translationsByEntity('plate_type', 'ru', 'description'),
          this.translationsByEntity('plate_type', 'en', 'description'),
        ]);
        return rows.map((t) => ({
          entityId: t.id,
          ru: ruTranslations.get(t.id) ?? null,
          en: enTranslations.get(t.id) ?? attrsDescription(t.attrsJsonb),
        }));
      }
    }
  }
}