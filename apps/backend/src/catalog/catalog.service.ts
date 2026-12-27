import { Injectable, NotFoundException } from '@nestjs/common';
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

  /** GET /api/catalog/countries — список стран со счётчиком типов (join Period+PlateType, groupBy). */
  async getCountries(): Promise<Array<Record<string, unknown>>> {
    const rows = await this.countries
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
      .leftJoin(PlateTypeEntity, 't', 't.periodId = p.id')
      .groupBy('c.id')
      .orderBy('c.sort', 'ASC')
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

  /** GET /api/catalog/countries/:slug — страна + её периоды. */
  async getCountry(slug: string) {
    const country = await this.countries.findOne({ where: { slug } });
    if (!country) throw new NotFoundException(`Страна "${slug}" не найдена`);

    const periods = await this.periods.find({
      where: { countryId: country.id },
      order: { fromYear: 'ASC' },
    });
    return { country, periods };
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
