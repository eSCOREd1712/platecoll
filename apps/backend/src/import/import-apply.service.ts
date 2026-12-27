import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { CountryEntity } from '../catalog/entities/country.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { FileEntity } from '../files/entities/file.entity';
import { FileService } from '../files/file.service';
import { TranslationService } from '../i18n/translation.service';
import type { PhotoManifestEntry } from './photo-manifest';
import { slugify } from '../catalog/slug.util';
import type { ParsedCountryRecord, ParsedTypeRecord } from './adapters/adapter.interface';

/**
 * Поля PlateType, которые импорт имеет право обновлять у существующей
 * записи. Поля из editedFields админа импортом НЕ перетираются
 * (ТЗ §5.1, architecture-review п.8).
 */
export const IMPORT_MANAGED_FIELDS = [
  'periodId',
  'typeCategoryId',
  'region',
  'attrsJsonb',
  'referenceFileId',
  'sourceRef',
] as const;

export type ImportPatch = Partial<Pick<PlateTypeEntity, (typeof IMPORT_MANAGED_FIELDS)[number]>>;

/**
 * Чистая сборка патча для существующего типа: проускаем поля, которые
 * админ правил вручную (edited_fields). Тестируется без БД.
 */
export function applyImportUpdate(existing: PlateTypeEntity, patch: ImportPatch): ImportPatch {
  const edited = new Set(existing.editedFields ?? []);
  const out: ImportPatch = {};
  for (const key of IMPORT_MANAGED_FIELDS) {
    if (edited.has(key)) continue;
    const value = patch[key];
    if (value === undefined) continue;
    // SAFETY: ключи ограничены IMPORT_MANAGED_FIELDS — подмножеством полей
    // PlateTypeEntity; присваивание в Record<string, unknown> безопасно.
    (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/**
 * Магия файлов → image content-type (для dedup-ключа и записи file.contentType).
 * Чистая функция; неизвестный формат → null (вызывающий решает судьбу фото).
 */
export function detectImageContentType(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString('latin1') === '\u0089PNG') return 'image/png';
  if (buffer.subarray(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

/**
 * Ключ S3 фото-эталога = sha256 содержимого (dedup по хэшу, задача 04 п.3):
 * одинаковое содержимое → одинаковый ключ → повторная загрузка пропускается.
 */
export function photoFileKey(buffer: Buffer, contentType: string): string {
  const sha = crypto.createHash('sha256').update(buffer).digest('hex');
  const ext = contentType.includes('png')
    ? 'png'
    : contentType.includes('gif')
      ? 'gif'
      : contentType.includes('webp')
        ? 'webp'
        : 'jpg';
  return `import/${sha}.${ext}`;
}

export interface ApplyCountryResult {
  created: number;
  updated: number;
  unchanged: number;
  photosUploaded: number;
  photosSkipped: number;
  errors: string[];
}

/**
 * Запись результатов парсинга в каталог (только mode=apply).
 *
 * Upsert-ключи: страна — slug(nameEn); период — (countryId, fromYear, toYear);
 * тип — sourceRef (<pageUrl>#<anchor>). Повторный прогон не создаёт
 * дубликатов (идемпотентность, AC задачи 04). rarity при создании = NULL
 * (решение 2026-12-26). Ручные правки (edited_fields) не перетираются.
 */
@Injectable()
export class ImportApplyService {
  constructor(
    @InjectRepository(CountryEntity)
    private readonly countries: Repository<CountryEntity>,
    @InjectRepository(PeriodEntity)
    private readonly periods: Repository<PeriodEntity>,
    @InjectRepository(TypeCategoryEntity)
    private readonly typeCategories: Repository<TypeCategoryEntity>,
    @InjectRepository(PlateTypeEntity)
    private readonly plateTypes: Repository<PlateTypeEntity>,
    @InjectRepository(FileEntity)
    private readonly files: Repository<FileEntity>,
    private readonly fileService: FileService,
    private readonly translations: TranslationService,
  ) {}

  /**
   * Загрузить фото в S3 с dedup по sha256; вернуть file.id.
   * Dry-run не вызывает этот метод вовсе (нет записи в S3).
   */
  async uploadPhotoDedup(buffer: Buffer, contentType: string): Promise<number> {
    const key = photoFileKey(buffer, contentType);
    const existing = await this.files.findOne({ where: { fileKey: key } });
    if (existing) return existing.id;
    try {
      const { fileId } = await this.fileService.uploadFile(buffer, {
        key,
        contentType,
        originalFileName: key.split('/').pop(),
      });
      return fileId;
    } catch (e) {
      // Гонка: другой прогон уже залил этот хэш — переиспользуем.
      const raced = await this.files.findOne({ where: { fileKey: key } });
      if (raced) return raced.id;
      throw e;
    }
  }

  /**
   * Применить одну страну (страна → периоды → типы + фото).
   * collect (задача 21) задан ⇒ S3 не сконфигурирован: фото НЕ скачиваются,
   * а URL эталона передаётся коллектору (манифест data/photo-availability.json).
   */
  async applyCountry(
    rec: ParsedCountryRecord,
    fetchPhoto: (url: string) => Promise<Buffer | null>,
    collect?: (entry: PhotoManifestEntry) => void,
  ): Promise<ApplyCountryResult> {
    const result: ApplyCountryResult = {
      created: 0,
      updated: 0,
      unchanged: 0,
      photosUploaded: 0,
      photosSkipped: 0,
      errors: [],
    };

    const country = await this.upsertCountry(rec);
    for (const type of rec.types) {
      try {
        const outcome = await this.applyType(country, type, fetchPhoto, result, collect);
        result[outcome]++;
      } catch (e) {
        result.errors.push(`${rec.nameEn}/${type.title}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return result;
  }

  // ---- внутреннее ----

  private async upsertCountry(rec: ParsedCountryRecord): Promise<CountryEntity> {
    const baseSlug = slugify(rec.nameEn) || 'country';
    let country = await this.countries.findOne({ where: { slug: baseSlug } });
    if (!country) {
      // Новая страна: БАЗОВЫЙ slug, если свободен; суффикс только при занятом
      // (architecture §5.1: «страна — по slug(nameEn) (занятый slug → суффикс)»).
      // Фикс задачи 12: раньше цикл начинался с attempt=2, и новая страна всегда
      // получала 'X-2' даже на пустой БД — ломало e2e-фильтры country='russia'.
      for (let attempt = 1; attempt <= 51; attempt++) {
        const candidate = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`;
        const taken = await this.countries.findOne({ where: { slug: candidate } });
        if (!taken) {
          country = await this.countries.save(
            this.countries.create({
              slug: candidate,
              nameEn: rec.nameEn,
              continent: rec.continent,
              status: rec.status,
            }),
          );
          break;
        }
      }
      if (!country) {
        country = await this.countries.save(
          this.countries.create({
            slug: `${baseSlug}-${Date.now().toString(36)}`,
            nameEn: rec.nameEn,
            continent: rec.continent,
            status: rec.status,
          }),
        );
      }
      return country;
    }
    // Существующую страну обновляем справочными полями (edited_fields у Country нет).
    let changed = false;
    if (rec.continent && country.continent !== rec.continent) {
      country.continent = rec.continent;
      changed = true;
    }
    if (country.status !== rec.status) {
      country.status = rec.status;
      changed = true;
    }
    if (changed) await this.countries.save(country);
    return country;
  }

  private async applyType(
    country: CountryEntity,
    type: ParsedTypeRecord,
    fetchPhoto: (url: string) => Promise<Buffer | null>,
    result: ApplyCountryResult,
    collect?: (entry: PhotoManifestEntry) => void,
  ): Promise<'created' | 'updated' | 'unchanged'> {
    const category = await this.typeCategories.findOne({ where: { slug: type.categorySlug } });
    if (!category) {
      throw new Error(`категория "${type.categorySlug}" не найдена (seed системных категорий)`);
    }
    const period = await this.findOrCreatePeriod(country.id, type);

    // Фото-эталон: скачать → dedup sha256 → file.id (ошибка фото не валяет тип).
    let referenceFileId: number | null = null;
    if (type.photoUrl && collect) {
      // Задача 21: S3 не сконфигурирован — не качаем, кладём URL в манифест.
      collect({ typeRef: type.sourceRef, photoUrl: type.photoUrl });
      result.photosSkipped++;
    } else if (type.photoUrl) {
      try {
        const buf = await fetchPhoto(type.photoUrl);
        if (buf) {
          const contentType = detectImageContentType(buf);
          if (!contentType) {
            result.photosSkipped++;
          } else {
            referenceFileId = await this.uploadPhotoDedup(buf, contentType);
            result.photosUploaded++;
          }
        } else {
          result.photosSkipped++;
        }
      } catch {
        result.photosSkipped++; // недоступное фото — в stats, не блокирует тип
      }
    }

    const attrsJsonb = type.description ? { description: type.description } : null;
    const existing = await this.plateTypes.findOne({ where: { sourceRef: type.sourceRef } });

    if (!existing) {
      const base = [country.slug, type.title, type.fromYear ?? '', type.toYear ?? ''].join('-');
      let slug = slugify(base) || 'type';
      for (let attempt = 2; attempt <= 50; attempt++) {
        const taken = await this.plateTypes.findOne({ where: { slug: `${slug}-${attempt}` } });
        if (!taken) break;
        slug = `${slugify(base)}-${attempt}`;
      }
      const takenExact = await this.plateTypes.findOne({ where: { slug } });
      if (takenExact) slug = `${slug}-${Date.now().toString(36)}`;
      await this.plateTypes.save(
        this.plateTypes.create({
          periodId: period.id,
          typeCategoryId: category.id,
          rarity: null, // при создании/импорте rarity=NULL (решение 2026-12-26)
          attrsJsonb,
          referenceFileId,
          slug,
          sourceRef: type.sourceRef,
          importedAt: new Date(),
        }),
      );
      // Решение (дуальная проверка задачи 10): описание из импорта НЕ ставим в очередь
      // ru→en — WLP — EN-источник, текст уже английский (native EN); автоперевод из RU
      // только испортил бы его. RU-описания заводит админ через catalog-admin CRUD —
      // его создание перехвачено хуком в CatalogAdminService.createPlateType.
      return 'created';
    }

    // Существующий тип: обновляем только поля вне edited_fields.
    const patch: ImportPatch = {
      periodId: period.id,
      typeCategoryId: category.id,
      attrsJsonb,
      referenceFileId: referenceFileId ?? existing.referenceFileId,
      sourceRef: type.sourceRef,
    };
    const effective = applyImportUpdate(existing, patch);
    const hasChanges = (Object.keys(effective) as Array<keyof ImportPatch>).some(
      (k) => JSON.stringify(effective[k]) !== JSON.stringify(existing[k]),
    );
    if (!hasChanges) return 'unchanged';
    Object.assign(existing, effective);
    await this.plateTypes.save(existing);
    return 'updated';
  }

  /** Период по (countryId, fromYear, toYear); null-эквивалентность через IsNull(). */
  private async findOrCreatePeriod(countryId: number, type: ParsedTypeRecord): Promise<PeriodEntity> {
    const where: Record<string, unknown> = { countryId };
    if (type.fromYear === null) where.fromYear = IsNull();
    else where.fromYear = type.fromYear;
    if (type.toYear === null) where.toYear = IsNull();
    else where.toYear = type.toYear;

    const existing = await this.periods.findOne({ where: where as never });
    if (existing) return existing;
    const saved = await this.periods.save(
      this.periods.create({
        countryId,
        fromYear: type.fromYear,
        toYear: type.toYear,
        titleRu: periodTitle(type),
        titleEn: periodTitle(type),
      }),
    );
    // Автоперевод названия периода ru→en (задача 10).
    // У страны хука нет: ParsedCountryRecord приходит без nameRu (WLP — EN-источник),
    // RU-названия стран заводит админ — его создание перехвачено в CatalogAdminService.
    this.translations.scheduleTranslate('period', saved.id, 'title', saved.titleRu);
    return saved;
  }
}

function periodTitle(type: ParsedTypeRecord): string {
  const from = type.fromYear ?? '?';
  const to = type.toYear ?? 'н.в.';
  return `${from}–${to}`;
}