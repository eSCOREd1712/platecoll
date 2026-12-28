import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { CountryEntity } from './entities/country.entity';
import { PeriodEntity } from './entities/period.entity';
import { TypeCategoryEntity } from './entities/type-category.entity';
import { PlateTypeEntity } from './entities/plate-type.entity';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';
import { UserEntity } from '../users/entities/user.entity';
import { FileEntity } from '../files/entities/file.entity';
import { buildTypeFilters } from './type-filters';
import { readPhotoManifest } from '../import/photo-manifest';
import { CONTINENTS, mergeContinentCounts, type ContinentEntry } from './continent-meta';
import { TypeFilterQueryDto } from './dto/type-filter.dto';

/** Списочный элемент типа (getTypes/getPeriod). */
export interface PlateTypeListItem {
  id: number;
  slug: string;
  periodId: number;
  typeCategoryId: number;
  form: string | null;
  region: string | null;
  rarity: number | null;
  rarityManual: boolean;
  referenceFileId: number | null;
  category: { id: number; slug: string; nameRu: string; nameEn: string };
  /** Страна через период (задача 15: страна/период мелко на карточках списков). */
  country: { slug: string; nameRu: string | null; nameEn: string | null } | null;
  period: { titleRu: string | null; titleEn: string | null; fromYear: number | null; toYear: number | null };
}

/**
 * Ответ GET /api/catalog/types/:slug/photos (задача A4): все известные фото типа.
 * Только реальные URL — из привязки БД и манифеста photo-availability.json.
 */
export interface TypePhotosResponse {
  slug: string;
  /** sourceRef типа (= ключ typeRef в манифесте); null — не импортный тип. */
  sourceRef: string | null;
  referenceFileId: number | null;
  /** Публичный стрим эталона /api/catalog/types/:slug/reference; null если эталон не привязан или файл утерян. */
  referenceUrl: string | null;
  /** photoUrl из data/photo-availability.json по sourceRef; null если совпадений нет / манифеста нет. */
  manifestPhotoUrl: string | null;
}

/**
 * Публичное чтение каталога (ТЗ §5.1, архитектура §4):
 * страны → периоды → типы + витрина типа. Все методы — без авторизации.
 */
@Injectable()
export class CatalogService {
  constructor(
    @InjectRepository(CountryEntity)
    private readonly countries: Repository<CountryEntity>,
    @InjectRepository(PeriodEntity)
    private readonly periods: Repository<PeriodEntity>,
    @InjectRepository(PlateTypeEntity)
    private readonly plateTypes: Repository<PlateTypeEntity>,
    @InjectRepository(CollectionInstanceEntity)
    private readonly instances: Repository<CollectionInstanceEntity>,
    @InjectRepository(TypeCategoryEntity)
    private readonly typeCategories: Repository<TypeCategoryEntity>,
  ) {}

  /**
   * Публичный список категорий (задача 12): минимум полей для UI-фильтров.
   * Полный CRUD-лист остаётся в CatalogAdminService (админ-мутации).
   */
  async getPublicCategories(): Promise<Array<{ id: number; slug: string; nameRu: string; nameEn: string }>> {
    const rows = await this.typeCategories.find({ order: { id: 'ASC' } });
    return rows.map((c) => ({ id: c.id, slug: c.slug, nameRu: c.nameRu, nameEn: c.nameEn }));
  }

  /**
   * GET /api/catalog/continents — счётчики стран/типов по континентам
   * (перестройка каталога, решение 2026-12-27): всегда CONTINENTS.length записей.
   * Два GROUP BY (страны; типы через join period→country), сводка в памяти (без N+1).
   */
  async getContinents(): Promise<ContinentEntry[]> {
    const countryGroups = await this.countries
      .createQueryBuilder('c')
      .select('c.continent', 'code')
      .addSelect('COUNT(*)', 'cnt')
      .groupBy('c.continent')
      .getRawMany();
    const typeGroups = await this.plateTypes
      .createQueryBuilder('t')
      .innerJoin(PeriodEntity, 'p', 'p.id = t.periodId')
      .innerJoin(CountryEntity, 'c', 'c.id = p.countryId')
      .select('c.continent', 'code')
      .addSelect('COUNT(t.id)', 'cnt')
      .groupBy('c.continent')
      .getRawMany();
    return mergeContinentCounts(
      countryGroups.map((r) => ({ code: r.code as string | null, count: Number(r.cnt) })),
      typeGroups.map((r) => ({ code: r.code as string | null, count: Number(r.cnt) })),
    );
  }

  /**
   * GET /api/catalog/countries — список стран со счётчиком типов (join Period+PlateType, groupBy).
   * ?continent=af|am|as|eu|oc|other|general — фильтр по континенту ('other'/'general'/NULL → «Прочее»;
   * WLP 'am' = обе Америки, не дробим — решение 2026-12-27).
   * ?sort=ru|en — сортировка по nameRu/nameEn (default ru; решение пользователя 2026-12-28).
   */
  async getCountries(continent?: string, sort?: string): Promise<Array<Record<string, unknown>>> {
    const qb = this.countries
      .createQueryBuilder('c')
      .select('c.id', 'id')
      .addSelect('c.slug', 'slug')
      .addSelect('c.nameRu', 'nameRu')
      .addSelect('c.nameEn', 'nameEn')
      .addSelect('c.code', 'code')
      .addSelect('c.continent', 'continent')
      .addSelect('c.status', 'status')
      .addSelect('c.sort', 'sort')
      .addSelect('COUNT(t.id)', 'typesCount')
      .leftJoin(PeriodEntity, 'p', 'p.countryId = c.id')
      .leftJoin(PlateTypeEntity, 't', 't.periodId = p.id');

    const code = continent?.trim() ?? '';
    if (code) {
      const valid = new Set([...CONTINENTS.map((c) => c.code), 'general']);
      if (!valid.has(code)) {
        throw new BadRequestException(`Неизвестный континент "${code}"`);
      }
      if (code === 'other' || code === 'general') {
        qb.andWhere("(c.continent IS NULL OR c.continent = '' OR c.continent = 'general')");
      } else {
        qb.andWhere('c.continent = :continent', { continent: code });
      }
    }

    // Сортировка по локали (решение 2026-12-28): sort=ru|en → nameRu/nameEn,
    // default ru; sort/slug — тай-брейки (sort-колонка = ручной порядок).
    const nameOrder = sort === 'en' ? 'c.nameEn' : 'c.nameRu';
    const rows = await qb
      .groupBy('c.id')
      .orderBy(nameOrder, 'ASC')
      .addOrderBy('c.sort', 'ASC')
      .addOrderBy('c.slug', 'ASC')
      .getRawMany();

    return rows.map((r) => ({
      id: Number(r.id),
      slug: r.slug,
      nameRu: r.nameRu,
      nameEn: r.nameEn,
      code: r.code,
      continent: r.continent,
      status: r.status,
      sort: Number(r.sort),
      typesCount: Number(r.typesCount),
    }));
  }

  /** Разделитель двухуровневых регионов («Папка / Ребёнок», решение 2026-12-28). */
  private static readonly REGION_SEP = ' / ';

  /** EN-префикс папки племенных регионов (пара REGION_SEP для regionEn). */
  private static readonly REGION_EN_PREFIX = 'Native American Plates / ';

  /**
   * Сортировка строк по локали (решение 2026-12-28): isEn → ключ EN
   * (fallback RU), иначе RU; tie-break — второе поле (EN при ru, RU при en).
   */
  private static localeSort<T>(
    rows: T[],
    keys: (row: T) => { ru: string; en: string | null },
    isEn: boolean,
  ): T[] {
    return rows.sort((a, b) => {
      const ka = keys(a);
      const kb = keys(b);
      return isEn
        ? (ka.en ?? ka.ru).localeCompare(kb.en ?? kb.ru, 'en') ||
            ka.ru.localeCompare(kb.ru, 'ru')
        : ka.ru.localeCompare(kb.ru, 'ru') ||
            (ka.en ?? '').localeCompare(kb.en ?? '', 'en');
    });
  }

  /**
   * GET /api/catalog/countries/:slug — страна + её периоды + grouped «города/регионы»
   * (plate_type.region по стране, где не NULL; перестройка каталога, решение 2026-12-27).
   * ?region=X — иерархия «регионы первичны» (решение 2026-12-28): годы живут
   * внутри региона, поэтому периоды ограничиваются теми, у которых есть хотя
   * бы один тип с region=X (плитка региона → /catalog/:country?region=X).
   * ?sort=ru|en — сортировка периодов (titleRu/titleEn) и регионов по локали
   * (default ru, решение 2026-12-28). ?regionParent=X — страница папки:
   * {folder: {region, regionEn}, children: [...]} — дети (region LIKE 'X / %')
   * без префикса, отсортированы по локали; folder.regionEn — из префикса
   * regionEn строк (данные, не хардкод). Группировка племенных регионов США.
   */
  async getCountry(
    slug: string,
    region?: string,
    sort?: string,
    regionParent?: string,
  ) {
    const country = await this.countries.findOne({ where: { slug } });
    if (!country) throw new NotFoundException(`Страна "${slug}" не найдена`);

    const regionFilter = region?.trim() ?? '';
    const parentFilter = regionParent?.trim() ?? '';
    const isEn = sort === 'en';
    const titleOrder = isEn ? 'p.titleEn' : 'p.titleRu';

    let periods: PeriodEntity[];
    if (regionFilter) {
      const rows = await this.plateTypes
        .createQueryBuilder('t')
        .innerJoin(PeriodEntity, 'p', 'p.id = t.periodId')
        .where('p.countryId = :countryId', { countryId: country.id })
        .andWhere('t.region = :region', { region: regionFilter })
        .select('p.id', 'periodId')
        .groupBy('p.id')
        .getRawMany();
      const ids = rows.map((r) => Number(r.periodId));
      periods = ids.length
        ? await this.periods
            .createQueryBuilder('p')
            .where('p.id IN (:...ids)', { ids })
            .orderBy(titleOrder, 'ASC')
            .addOrderBy('p.fromYear', 'ASC')
            .getMany()
        : [];
    } else {
      periods = await this.periods
        .createQueryBuilder('p')
        .where('p.countryId = :countryId', { countryId: country.id })
        .orderBy(titleOrder, 'ASC')
        .addOrderBy('p.fromYear', 'ASC')
        .getMany();
    }

    if (parentFilter) {
      // Дети папки: region = «<папка> / <ребёнок>», в ответе — без префикса.
      // LIKE-спецсимволы входного параметра экранированы (ESCAPE '\').
      const sep = CatalogService.REGION_SEP;
      const escaped = parentFilter.replace(/[\\%_]/g, (m) => `\\${m}`);
      const rows = await this.plateTypes
        .createQueryBuilder('t')
        .innerJoin(PeriodEntity, 'p', 'p.id = t.periodId')
        .where('p.countryId = :countryId', { countryId: country.id })
        .andWhere("t.region LIKE :pref ESCAPE '\\'", {
          pref: `${escaped}${sep}%`,
        })
        .select('t.region', 'region')
        .addSelect('MAX(t.regionEn)', 'regionEn')
        .addSelect('COUNT(t.id)', 'typesCount')
        .groupBy('t.region')
        .getRawMany();
      const children = rows.map((r) => {
        const full: string = r.region as string;
        const en: string | null = (r.regionEn as string | null) ?? null;
        return {
          region: full.slice(parentFilter.length + sep.length),
          regionEn: en?.startsWith(CatalogService.REGION_EN_PREFIX)
            ? en.slice(CatalogService.REGION_EN_PREFIX.length)
            : en,
          typesCount: Number(r.typesCount),
        };
      });
      CatalogService.localeSort(
        children,
        (c) => ({ ru: c.region, en: c.regionEn }),
        isEn,
      );
      // EN-имя папки — из префикса regionEn первой строки (данные, не хардкод).
      const enSource = rows.find((r) => {
        const en = r.regionEn as string | null;
        return !!en && en.includes(sep);
      })?.regionEn as string | null | undefined;
      const enIndex = enSource ? enSource.indexOf(sep) : -1;
      return {
        country,
        folder: {
          region: parentFilter,
          regionEn: enIndex > 0 ? (enSource as string).slice(0, enIndex) : null,
        },
        children,
      };
    }

    // Регионы только там, где реально заполнены (города появятся из источников
    // с региональными системами — авtonomer и др.); пустой массив = секции нет в UI.
    // Сортировка по локали (решение 2026-12-28): sort=en → regionEn, default ru.
    const regionRows = await this.plateTypes
      .createQueryBuilder('t')
      .innerJoin(PeriodEntity, 'p', 'p.id = t.periodId')
      .where('p.countryId = :countryId', { countryId: country.id })
      .andWhere("t.region IS NOT NULL AND t.region <> ''")
      .select('t.region', 'region')
      .addSelect('MAX(t.regionEn)', 'regionEn')
      .addSelect('COUNT(t.id)', 'typesCount')
      .groupBy('t.region')
      .getRawMany();
    const regions = regionRows.map((r) => ({
      region: r.region as string,
      regionEn: (r.regionEn as string | null) ?? null,
      typesCount: Number(r.typesCount),
    }));
    CatalogService.localeSort(
      regions,
      (r) => ({ ru: r.region, en: r.regionEn }),
      isEn,
    );

    return { country, periods, regions };
  }

  /** GET /api/catalog/periods/:id — период + его типы (маршрут SSR-страницы периода). */
  async getPeriod(id: number) {
    const period = await this.periods.findOne({ where: { id } });
    if (!period) throw new NotFoundException(`Период #${id} не найден`);

    const qb = this.plateTypes
      .createQueryBuilder('t')
      .leftJoin(PeriodEntity, 'p', 'p.id = t.periodId')
      .leftJoin(TypeCategoryEntity, 'cat', 'cat.id = t.typeCategoryId')
      .leftJoin(CountryEntity, 'c', 'c.id = p.countryId')
      .where('t.periodId = :id', { id })
      .orderBy('t.slug', 'ASC');
    const types = await this.selectListFields(qb).getRawMany();
    return { period, types: types.map(mapTypeListRow) };
  }

  /** GET /api/catalog/types — фильтры + пагинация → {items, total}. */
  async getTypes(dto: TypeFilterQueryDto): Promise<{ items: PlateTypeListItem[]; total: number }> {
    const limit = dto.limit ?? 20;
    const offset = dto.offset ?? 0;
    const { conditions, params } = buildTypeFilters(dto);

    const makeQb = (): SelectQueryBuilder<PlateTypeEntity> => {
      const qb = this.plateTypes
        .createQueryBuilder('t')
        .leftJoin(PeriodEntity, 'p', 'p.id = t.periodId')
        .leftJoin(TypeCategoryEntity, 'cat', 'cat.id = t.typeCategoryId')
        .leftJoin(CountryEntity, 'c', 'c.id = p.countryId');
      if (conditions.length) {
        qb.where(conditions.map((cond) => `(${cond})`).join(' AND '));
      } else {
        qb.where('1 = 1');
      }
      qb.setParameters(params);
      return qb;
    };

    const total = await makeQb().getCount();
    const rows = await this.selectListFields(makeQb())
      .orderBy('t.slug', 'ASC')
      .offset(offset)
      .limit(limit)
      .getRawMany();

    return { items: rows.map(mapTypeListRow), total };
  }

  /**
   * GET /api/catalog/types/:slug — тип + атрибуты + эталон + витрина.
   * Витрина считается ОДНИМ запросом: все CollectionInstance типа join User
   * (по статусам), группировка — в памяти (без N+1).
   */
  async getType(slug: string) {
    const row = await this.plateTypes
      .createQueryBuilder('t')
      .leftJoin(TypeCategoryEntity, 'cat', 'cat.id = t.typeCategoryId')
      .leftJoin(PeriodEntity, 'p', 'p.id = t.periodId')
      .leftJoin(CountryEntity, 'c', 'c.id = p.countryId')
      .leftJoin(FileEntity, 'f', 'f.id = t.referenceFileId')
      .select('t.id', 'id')
      .addSelect('t.slug', 'slug')
      .addSelect('t.periodId', 'periodId')
      .addSelect('t.typeCategoryId', 'typeCategoryId')
      .addSelect('t.form', 'form')
      .addSelect('t.region', 'region')
      .addSelect('t.regionEn', 'regionEn')
      .addSelect('t.rarity', 'rarity')
      .addSelect('t.rarityManual', 'rarityManual')
      .addSelect('t.attrsJsonb', 'attrsJsonb')
      .addSelect('t.referenceFileId', 'referenceFileId')
      .addSelect('t.sourceRef', 'sourceRef')
      .addSelect('cat.id', 'categoryId')
      .addSelect('cat.slug', 'categorySlug')
      .addSelect('cat.nameRu', 'categoryNameRu')
      .addSelect('cat.nameEn', 'categoryNameEn')
      .addSelect('p.fromYear', 'periodFromYear')
      .addSelect('p.toYear', 'periodToYear')
      .addSelect('p.titleRu', 'periodTitleRu')
      .addSelect('p.titleEn', 'periodTitleEn')
      .addSelect('c.id', 'countryId')
      .addSelect('c.slug', 'countrySlug')
      .addSelect('c.nameRu', 'countryNameRu')
      .addSelect('c.nameEn', 'countryNameEn')
      .addSelect('f.id', 'fileId')
      .addSelect('f.fileKey', 'fileKey')
      .where('t.slug = :slug', { slug })
      .getRawOne();
    if (!row) throw new NotFoundException(`Тип "${slug}" не найден`);

    // Витрина: один запрос по всем экземплярам типа + логины владельцев.
    const showcaseRows = await this.instances
      .createQueryBuilder('ci')
      .leftJoin(UserEntity, 'u', 'u.id = ci.userId')
      .select('ci.id', 'instanceId')
      .addSelect('ci.userId', 'userId')
      .addSelect('ci.status', 'status')
      .addSelect('ci.priceRub', 'priceRub')
      .addSelect('u.login', 'login')
      .where('ci.plateTypeId = :id', { id: Number(row.id) })
      .orderBy('ci.id', 'ASC')
      .getRawMany();

    const owners: Array<{ userId: number; login: string }> = [];
    const want: Array<{ userId: number; login: string }> = [];
    const sale: Array<{ instanceId: number; userId: number; login: string; priceRub: number | null }> = [];
    const seenOwners = new Set<number>();
    const seenWant = new Set<number>();
    for (const r of showcaseRows) {
      const userId = Number(r.userId);
      if (r.status === 'in_collection') {
        if (!seenOwners.has(userId)) {
          seenOwners.add(userId);
          owners.push({ userId, login: r.login });
        }
      } else if (r.status === 'want') {
        if (!seenWant.has(userId)) {
          seenWant.add(userId);
          want.push({ userId, login: r.login });
        }
      } else if (r.status === 'for_sale') {
        sale.push({
          instanceId: Number(r.instanceId),
          userId,
          login: r.login,
          priceRub: r.priceRub == null ? null : Number(r.priceRub),
        });
      }
    }

    return {
      type: {
        id: Number(row.id),
        slug: row.slug,
        periodId: Number(row.periodId),
        typeCategoryId: Number(row.typeCategoryId),
        form: row.form,
        region: row.region,
        regionEn: row.regionEn ?? null,
        rarity: row.rarity == null ? null : Number(row.rarity),
        // SQLite-сырой SELECT отдаёт boolean-колонку как 1/0 — нормализуем в boolean.
        rarityManual: Boolean(row.rarityManual),
        attrsJsonb: row.attrsJsonb ?? null,
        sourceRef: row.sourceRef ?? null,
      },
      category: {
        id: Number(row.categoryId),
        slug: row.categorySlug,
        nameRu: row.categoryNameRu,
        nameEn: row.categoryNameEn,
      },
      period: {
        fromYear: row.periodFromYear == null ? null : Number(row.periodFromYear),
        toYear: row.periodToYear == null ? null : Number(row.periodToYear),
        titleRu: row.periodTitleRu ?? null,
        titleEn: row.periodTitleEn ?? null,
      },
      country: {
        id: Number(row.countryId),
        slug: row.countrySlug,
        nameRu: row.countryNameRu,
        nameEn: row.countryNameEn ?? null,
      },
      referenceFile: row.fileId == null ? null : { id: Number(row.fileId), fileKey: row.fileKey },
      showcase: { ownersCount: owners.length, owners, want, sale },
    };
  }

  /**
   * fileKey фото-эталона типа: plate_type.reference_file_id → file.fileKey
   * (задача 11, фикс дуальной проверки — публичный стрим для гостя).
   * Произвольный fileKey НЕ принимается: только привязанный эталон
   * (SSRF/ACL-безопасно). Тип/привязка/запись файла отсутствуют → 404.
   */
  async getReferenceFileKey(slug: string): Promise<string> {
    const row = await this.plateTypes
      .createQueryBuilder('t')
      .leftJoin(FileEntity, 'f', 'f.id = t.referenceFileId')
      .select('t.id', 'id')
      .addSelect('f.fileKey', 'fileKey')
      .where('t.slug = :slug', { slug })
      .getRawOne();
    if (!row) throw new NotFoundException(`Тип "${slug}" не найден`);
    if (!row.fileKey) {
      throw new NotFoundException(`Для типа "${slug}" эталонное фото не привязано`);
    }
    return String(row.fileKey);
  }

  /**
   * Задача A4 (admin GET /api/catalog/types/:slug/photos): все известные фото типа.
   * Эталон — из plate_type.reference_file_id (стримится публичным reference-роутом);
   * источник — photoUrl манифеста data/photo-availability.json, ключ которого равен
   * sourceRef типа (формат <pageUrl>#<anchor>, см. import/photo-manifest.ts).
   * Ничего не достраивается: нет привязки/совпадения → null.
   */
  async getTypePhotos(slug: string): Promise<TypePhotosResponse> {
    const row = await this.plateTypes
      .createQueryBuilder('t')
      .leftJoin(FileEntity, 'f', 'f.id = t.referenceFileId')
      .select('t.id', 'id')
      .addSelect('t.slug', 'slug')
      .addSelect('t.sourceRef', 'sourceRef')
      .addSelect('t.referenceFileId', 'referenceFileId')
      .addSelect('f.fileKey', 'fileKey')
      .where('t.slug = :slug', { slug })
      .getRawOne();
    if (!row) throw new NotFoundException(`Тип "${slug}" не найден`);

    const sourceRef = row.sourceRef == null ? null : String(row.sourceRef);
    // Манифест вне git и его дописывает импорт — читаем свежим, без кэша.
    let manifestPhotoUrl: string | null = null;
    if (sourceRef) {
      const entry = readPhotoManifest()?.entries.find((e) => e.typeRef === sourceRef);
      manifestPhotoUrl = entry ? entry.photoUrl : null;
    }

    return {
      slug: String(row.slug),
      sourceRef,
      referenceFileId: row.referenceFileId == null ? null : Number(row.referenceFileId),
      referenceUrl:
        row.fileKey == null
          ? null
          : `/api/catalog/types/${encodeURIComponent(String(row.slug))}/reference`,
      manifestPhotoUrl,
    };
  }

  /** Общий список select-полей для getTypes/getPeriod. */
  private selectListFields(qb: SelectQueryBuilder<PlateTypeEntity>): SelectQueryBuilder<PlateTypeEntity> {
    return qb
      .select('t.id', 'id')
      .addSelect('t.slug', 'slug')
      .addSelect('t.periodId', 'periodId')
      .addSelect('t.typeCategoryId', 'typeCategoryId')
      .addSelect('t.form', 'form')
      .addSelect('t.region', 'region')
      .addSelect('t.rarity', 'rarity')
      .addSelect('t.rarityManual', 'rarityManual')
      .addSelect('t.referenceFileId', 'referenceFileId')
      .addSelect('cat.id', 'categoryId')
      .addSelect('cat.slug', 'categorySlug')
      .addSelect('cat.nameRu', 'categoryNameRu')
      .addSelect('cat.nameEn', 'categoryNameEn')
      // Задача 15: страна+период в списочных ответах — плотные PlateCard.
      .addSelect('c.slug', 'countrySlug')
      .addSelect('c.nameRu', 'countryNameRu')
      .addSelect('c.nameEn', 'countryNameEn')
      .addSelect('p.titleRu', 'periodTitleRu')
      .addSelect('p.titleEn', 'periodTitleEn')
      .addSelect('p.fromYear', 'periodFromYear')
      .addSelect('p.toYear', 'periodToYear');
  }
}

type RawTypeListRow = Record<string, unknown>;

function mapTypeListRow(r: RawTypeListRow): PlateTypeListItem {
  return {
    id: Number(r.id),
    slug: String(r.slug),
    periodId: Number(r.periodId),
    typeCategoryId: Number(r.typeCategoryId),
    form: r.form == null ? null : String(r.form),
    region: r.region == null ? null : String(r.region),
    rarity: r.rarity == null ? null : Number(r.rarity),
    rarityManual: Boolean(r.rarityManual),
    referenceFileId: r.referenceFileId == null ? null : Number(r.referenceFileId),
    category: {
      id: Number(r.categoryId),
      slug: String(r.categorySlug),
      nameRu: String(r.categoryNameRu ?? ''),
      nameEn: String(r.categoryNameEn ?? ''),
    },
    country:
      r.countrySlug == null
        ? null
        : {
            slug: String(r.countrySlug),
            nameRu: r.countryNameRu == null ? null : String(r.countryNameRu),
            nameEn: r.countryNameEn == null ? null : String(r.countryNameEn),
          },
    period: {
      titleRu: r.periodTitleRu == null ? null : String(r.periodTitleRu),
      titleEn: r.periodTitleEn == null ? null : String(r.periodTitleEn),
      fromYear: r.periodFromYear == null ? null : Number(r.periodFromYear),
      toYear: r.periodToYear == null ? null : Number(r.periodToYear),
    },
  };
}
