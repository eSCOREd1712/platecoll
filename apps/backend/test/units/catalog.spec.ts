import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdatePeriodDto } from '../../src/catalog/dto/period.dto';
import { CreatePlateTypeDto, UpdatePlateTypeDto } from '../../src/catalog/dto/plate-type.dto';
import { slugify } from '../../src/catalog/slug.util';
import { buildTypeFilters, TypeListFilters } from '../../src/catalog/type-filters';
import { CONTINENTS, mergeContinentCounts, normalizeContinentCode } from '../../src/catalog/continent-meta';
import { CatalogService } from '../../src/catalog/catalog.service';
import { CatalogAdminService } from '../../src/catalog/catalog-admin.service';
import { RarityService } from '../../src/rarity/rarity.service';
import { applyImportUpdate } from '../../src/import/import-apply.service';
import { AdminGuard } from '../../src/auth/admin.guard';
import { CountryGroupMemberEntity } from '../../src/catalog/entities/country-group-member.entity';
import type { AuditService } from '../../src/audit/audit.service';
import type { TranslationService } from '../../src/i18n/translation.service';
import type { DataSource } from 'typeorm';

/**
 * Unit-тесты чистых функций catalog (задача 03 п.5): slug-генерация
 * и сборка условий фильтрации /api/catalog/types. Без БД и сети.
 */
describe('slugify (src/catalog/slug.util.ts)', () => {
  it('транслитерирует кириллицу и нормализует разделители', () => {
    expect(slugify('Привет Мир!')).toBe('privet-mir');
  });

  it('склеивает пунктуацию/пробелы в одиночный дефис и срезает края', () => {
    expect(slugify('  США (1830–1991)  ')).toBe('ssha-1830-1991');
    expect(slugify('Россия / СССР')).toBe('rossiya-sssr');
  });

  it('латиница проходит как есть, в нижнем регистре', () => {
    expect(slugify('Republic of China')).toBe('republic-of-china');
    expect(slugify('GB-Round')).toBe('gb-round');
  });

  it('ъ и ь выпадают, й/ы дают y', () => {
    expect(slugify('объект')).toBe('obekt');
    expect(slugify('мышь')).toBe('mysh');
  });

  it('пустая строка → пустой slug', () => {
    expect(slugify('')).toBe('');
    expect(slugify('!!! ???')).toBe('');
  });
});

describe('buildTypeFilters (src/catalog/type-filters.ts)', () => {
  it('пустые фильтры → без условий и параметров', () => {
    const built = buildTypeFilters({});
    expect(built.conditions).toEqual([]);
    expect(built.params).toEqual({});
  });

  it('страна по slug → условие через join периода+страны (c.slug)', () => {
    const built = buildTypeFilters({ country: 'russia' });
    expect(built.conditions).toEqual(['c.slug = :country']);
    expect(built.params).toEqual({ country: 'russia' });
  });

  it('страна числом → c.id, параметр приводится к number', () => {
    const built = buildTypeFilters({ country: '5' });
    expect(built.conditions).toEqual(['c.id = :country']);
    expect(built.params).toEqual({ country: 5 });
  });

  it('период и категория', () => {
    const built = buildTypeFilters({ period: 3, category: 'civil' });
    expect(built.conditions).toEqual(['t.periodId = :period', 'cat.slug = :category']);
    expect(built.params).toEqual({ period: 3, category: 'civil' });
  });

  it('категория числом → cat.id', () => {
    const built = buildTypeFilters({ category: '7' });
    expect(built.conditions).toEqual(['cat.id = :category']);
    expect(built.params).toEqual({ category: 7 });
  });

  it('форма, регион — точное совпадение', () => {
    const built = buildTypeFilters({ form: 'rect', region: 'Москва' });
    expect(built.conditions).toEqual(['t.form = :form', 't.region = :region']);
    expect(built.params).toEqual({ form: 'rect', region: 'Москва' });
  });

  it('диапазон редкости rarityMin/rarityMax', () => {
    const built = buildTypeFilters({ rarityMin: 3, rarityMax: 8 });
    expect(built.conditions).toEqual(['t.rarity >= :rarityMin', 't.rarity <= :rarityMax']);
    expect(built.params).toEqual({ rarityMin: 3, rarityMax: 8 });
  });

  it('текстовый поиск q → регистронезависимый LOWER+LIKE по slug и region с обёрткой %', () => {
    const built = buildTypeFilters({ q: '77' });
    expect(built.conditions).toEqual(['(LOWER(t.slug) LIKE LOWER(:q) OR LOWER(t.region) LIKE LOWER(:q))']);
    expect(built.params).toEqual({ q: '%77%' });
  });

  it('все фильтры сразу — условия AND-независимы, параметры не теряются', () => {
    const filters: TypeListFilters = {
      country: 'usa',
      period: 2,
      category: 'police',
      form: 'square',
      region: 'Texas',
      rarityMin: 1,
      rarityMax: 10,
      q: 'x',
    };
    const built = buildTypeFilters(filters);
    expect(built.conditions).toHaveLength(8);
    expect(Object.keys(built.params).sort()).toEqual([
      'category', 'country', 'form', 'period', 'q', 'rarityMax', 'rarityMin', 'region',
    ]);
  });

  it('пустые строки фильтров игнорируются', () => {
    const built = buildTypeFilters({ country: '', region: '', q: '' });
    expect(built.conditions).toEqual([]);
    expect(built.params).toEqual({});
  });
});

// ---- Моки репозиториев/QB для unit-тестов сервисов (без БД и сети) ----

/** QB-моп: цепочка методов возвращает сам qb, терминалы — заданные результаты.
 *  qb.calls — журнал вызовов цепочки (для ассертов условий фильтрации). */
interface MockQbResult {
  calls: Array<{ method: string; args: unknown[] }>;
  [key: string]: unknown;
}

function mockQb(opts: { rawOne?: Record<string, unknown>; rawMany?: Array<Record<string, unknown>>; count?: number; entities?: unknown[] }): MockQbResult {
  const qb: Record<string, unknown> = {};
  const calls: Array<{ method: string; args: unknown[] }> = [];
  qb.calls = calls;
  const chain = (method: string) => (...args: unknown[]) => {
    calls.push({ method, args });
    return qb;
  };
  for (const m of ['select', 'addSelect', 'leftJoin', 'innerJoin', 'where', 'andWhere', 'setParameters', 'orderBy', 'addOrderBy', 'offset', 'limit', 'groupBy']) {
    qb[m] = chain(m);
  }
  qb.getRawOne = async () => opts.rawOne ?? null;
  qb.getRawMany = async () => opts.rawMany ?? [];
  qb.getMany = async () => opts.entities ?? [];
  qb.getCount = async () => opts.count ?? 0;
  return qb as MockQbResult;
}

// Моки репозиториев в unit-тестах — on-the-flyany-объекты без полной типизации TypeORM.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRepo = any;

function mockRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    findOne: vi.fn(async () => null),
    find: vi.fn(async () => []),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => ({ id: 1, ...(x as object) })),
    remove: vi.fn(async () => undefined),
    delete: vi.fn(async () => ({ affected: 1 })),
    insert: vi.fn(async () => undefined),
    createQueryBuilder: vi.fn(() => mockQb({})),
    ...overrides,
  };
}

const TYPE_ROW = {
  id: 5, slug: 't-1', periodId: 1, typeCategoryId: 1, form: 'rect', region: null,
  rarity: 3, rarityManual: false, attrsJsonb: null, referenceFileId: null, sourceRef: null,
  categoryId: 1, categorySlug: 'civil', categoryNameRu: 'Гражданские', categoryNameEn: 'Civilian',
  periodFromYear: 1830, periodToYear: 1991, periodTitleRu: null,
  countryId: 1, countrySlug: 'russia', countryNameRu: 'Россия', fileId: null, fileKey: null,
};

describe('CatalogService (mock-репозитории, публичное чтение)', () => {
  it('getCountry: страна не найдена → 404', async () => {
    const svc = new CatalogService(mockRepo(), mockRepo(), mockRepo(), mockRepo(), mockRepo());
    await expect(svc.getCountry('nowhere')).rejects.toThrow(NotFoundException);
  });

  it('getCountry: страна + её периоды (+ пустой regions без типов с регионом)', async () => {
    const country = { id: 1, slug: 'russia' };
    const periods = [{ id: 10, fromYear: 1830 }];
    // Периоды читаются через QB (сортировка по локали titleRu/titleEn,
    // решение 2026-12-28) — мокаем цепочку до getMany.
    const svc = new CatalogService(
      mockRepo({ findOne: vi.fn(async () => country) }),
      mockRepo({ createQueryBuilder: vi.fn(() => mockQb({ entities: periods })) }),
      mockRepo(),
      mockRepo(),
      mockRepo(),
    );
    await expect(svc.getCountry('russia')).resolves.toEqual({ country, periods, regions: [] });
  });

  it('getCountry: grouped «города/регионы» из plate_type.region (счётчики → числа)', async () => {
    const country = { id: 7, slug: 'france' };
    const plateTypes = mockRepo({
      createQueryBuilder: vi.fn(() =>
        mockQb({ rawMany: [{ region: 'Иль-де-France', typesCount: '12' }, { region: 'Прованс', typesCount: 3 }] }),
      ),
    });
    const svc = new CatalogService(
      mockRepo({ findOne: vi.fn(async () => country) }),
      mockRepo({ find: vi.fn(async () => []) }),
      plateTypes,
      mockRepo(),
      mockRepo(),
    );
    await expect(svc.getCountry('france')).resolves.toMatchObject({
      regions: [
        { region: 'Иль-де-France', typesCount: 12 },
        { region: 'Прованс', typesCount: 3 },
      ],
    });
  });

  it('getCountry: ?sort=en — регионы сортируются по regionEn (решение 2026-12-28)', async () => {
    const country = { id: 7, slug: 'france' };
    const plateTypes = mockRepo({
      createQueryBuilder: vi.fn(() =>
        mockQb({
          rawMany: [
            { region: 'Прованс', regionEn: 'Provence', typesCount: '3' },
            { region: 'Иль-де-France', regionEn: 'Île-de-France', typesCount: '12' },
          ],
        }),
      ),
    });
    const svc = new CatalogService(
      mockRepo({ findOne: vi.fn(async () => country) }),
      mockRepo(),
      plateTypes,
      mockRepo(),
      mockRepo(),
    );
    await expect(svc.getCountry('france', undefined, 'en')).resolves.toMatchObject({
      regions: [
        { region: 'Иль-де-France', regionEn: 'Île-de-France', typesCount: 12 },
        { region: 'Прованс', regionEn: 'Provence', typesCount: 3 },
      ],
    });
  });

  it('getCountry: ?regionParent=X — дети папки без префикса + метаданные папки', async () => {
    const country = { id: 7, slug: 'usa' };
    const plateTypes = mockRepo({
      createQueryBuilder: vi.fn(() =>
        mockQb({
          rawMany: [
            { region: 'Номерные знаки коренных жителей / Чероки', regionEn: 'Native American Plates / Cherokee Nation', typesCount: '4' },
            { region: 'Номерные знаки коренных жителей / Апачи', regionEn: 'Native American Plates / Apache Tribe', typesCount: '2' },
          ],
        }),
      ),
    });
    const svc = new CatalogService(
      mockRepo({ findOne: vi.fn(async () => country) }),
      mockRepo(),
      plateTypes,
      mockRepo(),
      mockRepo(),
    );
    // Сортировка детей по локали ru: «Апачи» < «Чероки»; префикс отрезан у обоих полей.
    await expect(
      svc.getCountry('usa', undefined, undefined, 'Номерные знаки коренных жителей'),
    ).resolves.toMatchObject({
      folder: { region: 'Номерные знаки коренных жителей', regionEn: 'Native American Plates' },
      children: [
        { region: 'Апачи', regionEn: 'Apache Tribe', typesCount: 2 },
        { region: 'Чероки', regionEn: 'Cherokee Nation', typesCount: 4 },
      ],
    });
  });

  it('getType: тип не найден → 404', async () => {
    const plateTypes = mockRepo({ createQueryBuilder: vi.fn(() => mockQb({})) });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
    await expect(svc.getType('nowhere')).rejects.toThrow(NotFoundException);
  });

  it('getType: витрина одним запросом — группировка in_collection/want/for_sale', async () => {
    const plateTypes = mockRepo({ createQueryBuilder: vi.fn(() => mockQb({ rawOne: TYPE_ROW })) });
    const instancesQb = mockQb({
      rawMany: [
        { instanceId: 1, userId: 10, status: 'in_collection', priceRub: null, login: 'alice' },
        { instanceId: 2, userId: 11, status: 'want', priceRub: null, login: 'bob' },
        { instanceId: 3, userId: 10, status: 'for_sale', priceRub: '1500', login: 'alice' },
      ],
    });
    const instances = mockRepo({ createQueryBuilder: vi.fn(() => instancesQb) });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, instances, mockRepo());

    const res = await svc.getType('t-1');
    expect(res.showcase.ownersCount).toBe(1);
    expect(res.showcase.owners).toEqual([{ userId: 10, login: 'alice' }]);
    expect(res.showcase.want).toEqual([{ userId: 11, login: 'bob' }]);
    expect(res.showcase.sale).toEqual([{ instanceId: 3, userId: 10, login: 'alice', priceRub: 1500 }]);
    // Витрина — ОДИН запрос по всем экземплярам (без N+1).
    expect(instances.createQueryBuilder).toHaveBeenCalledTimes(1);
  });

  it('getTypes: список с total и маппингом строк', async () => {
    const qb = mockQb({
      count: 1,
      rawMany: [{ ...TYPE_ROW, attrsJsonb: undefined, sourceRef: undefined }],
    });
    const plateTypes = mockRepo({ createQueryBuilder: vi.fn(() => qb) });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
    const res = await svc.getTypes({});
    expect(res.total).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].slug).toBe('t-1');
    expect(res.items[0].category.slug).toBe('civil');
    // Задача 15: страна+период в списочном элементе (плотные карточки).
    expect(res.items[0].country).toEqual({ slug: 'russia', nameRu: 'Россия', nameEn: null });
    expect(res.items[0].period).toEqual({ titleRu: null, titleEn: null, fromYear: 1830, toYear: 1991 });
  });
});

describe('CatalogService.getReferenceFileKey (публичный эталон, задача 11 фикс)', () => {
  it('тип не найден → 404', async () => {
    const plateTypes = mockRepo({ createQueryBuilder: vi.fn(() => mockQb({})) });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
    await expect(svc.getReferenceFileKey('nowhere')).rejects.toThrow(NotFoundException);
  });

  it('тип без привязанного эталона (fileKey null) → 404', async () => {
    const plateTypes = mockRepo({
      createQueryBuilder: vi.fn(() => mockQb({ rawOne: { id: 5, fileKey: null } })),
    });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
    await expect(svc.getReferenceFileKey('t-1')).rejects.toThrow(NotFoundException);
  });

  it('тип с эталоном → fileKey из привязки (не произвольный ввод)', async () => {
    const plateTypes = mockRepo({
      createQueryBuilder: vi.fn(() => mockQb({ rawOne: { id: 5, fileKey: 'uploads/ref-1.png' } })),
    });
    const svc = new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
    await expect(svc.getReferenceFileKey('t-1')).resolves.toBe('uploads/ref-1.png');
  });
});

/** Временный манифест photo-availability.json для тестов getTypePhotos (задача A4). */
function tempManifestPath(entries: Array<{ typeRef: string; photoUrl: string }>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-manifest-'));
  const file = path.join(dir, 'photo-availability.json');
  fs.writeFileSync(file, JSON.stringify({ generatedAt: new Date().toISOString(), entries }), 'utf8');
  return file;
}

describe('CatalogService.getTypePhotos (admin фото-ссылки типа, задача A4)', () => {
  // Модалка модалкой, а сервис — с QB-моком plate_type (3-й аргумент ctor).
  function photosService(rawOne: Record<string, unknown> | null) {
    const plateTypes = mockRepo({ createQueryBuilder: vi.fn(() => mockQb({ rawOne: rawOne ?? undefined })) });
    return new CatalogService(mockRepo(), mockRepo(), plateTypes, mockRepo(), mockRepo());
  }

  const PHOTO_ROW = {
    id: 5, slug: 't-1', sourceRef: null, referenceFileId: null, fileKey: null,
  };

  it('тип не найден → 404', async () => {
    const svc = photosService(null);
    await expect(svc.getTypePhotos('nowhere')).rejects.toThrow(NotFoundException);
  });

  it('без эталона и без sourceRef → все URL null (манифест не читается)', async () => {
    vi.stubEnv('PHOTO_MANIFEST_PATH', path.join(os.tmpdir(), 'definitely-missing-photo-manifest.json'));
    try {
      const svc = photosService({ ...PHOTO_ROW });
      await expect(svc.getTypePhotos('t-1')).resolves.toEqual({
        slug: 't-1',
        sourceRef: null,
        referenceFileId: null,
        referenceUrl: null,
        manifestPhotoUrl: null,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('sourceRef есть, но манифеста нет (битый путь) → manifestPhotoUrl null, без падения', async () => {
    vi.stubEnv('PHOTO_MANIFEST_PATH', path.join(os.tmpdir(), 'definitely-missing-photo-manifest.json'));
    try {
      const svc = photosService({ ...PHOTO_ROW, sourceRef: 'http://www.worldlicenseplates.com/world/X.html#A' });
      const res = await svc.getTypePhotos('t-1');
      expect(res.sourceRef).toBe('http://www.worldlicenseplates.com/world/X.html#A');
      expect(res.manifestPhotoUrl).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('манифест с записью по sourceRef → manifestPhotoUrl = photoUrl (точное совпадение ключа)', async () => {
    const ref = 'http://www.worldlicenseplates.com/world/AT_BAH2.html#AB';
    vi.stubEnv('PHOTO_MANIFEST_PATH', tempManifestPath([
      { typeRef: 'http://other.example/page.html#ZZ', photoUrl: 'http://other.example/zz.jpg' },
      { typeRef: ref, photoUrl: 'http://www.worldlicenseplates.com/jpglps/AT_BSAB_GI.jpg' },
    ]));
    try {
      const svc = photosService({ ...PHOTO_ROW, sourceRef: ref });
      const res = await svc.getTypePhotos('t-1');
      expect(res.manifestPhotoUrl).toBe('http://www.worldlicenseplates.com/jpglps/AT_BSAB_GI.jpg');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('эталон привязан (fileKey) → referenceUrl на публичный стрим, referenceFileId числом', async () => {
    const svc = photosService({ ...PHOTO_ROW, referenceFileId: '42', fileKey: 'uploads/ref-1.png' });
    const res = await svc.getTypePhotos('t-1');
    expect(res.referenceFileId).toBe(42);
    expect(res.referenceUrl).toBe('/api/catalog/types/t-1/reference');
    expect(res.manifestPhotoUrl).toBeNull();
  });

  it('referenceFileId есть, но запись файла утеряна (fileKey null) → referenceUrl null', async () => {
    const svc = photosService({ ...PHOTO_ROW, referenceFileId: 42, fileKey: null });
    const res = await svc.getTypePhotos('t-1');
    expect(res.referenceFileId).toBe(42);
    expect(res.referenceUrl).toBeNull();
  });
});

describe('CatalogAdminService (mock-репозитории, мутации + аудит)', () => {
  function makeAdmin(overrides: {
    countries?: AnyRepo;
    periods?: AnyRepo;
    plateTypes?: AnyRepo;
    categories?: AnyRepo;
    attributeDefs?: AnyRepo;
    groups?: AnyRepo;
    dataSource?: DataSource;
    auditLog?: ReturnType<typeof vi.fn>;
    translationsSchedule?: ReturnType<typeof vi.fn>;
  } = {}) {
    const auditLog = overrides.auditLog ?? vi.fn(async () => undefined);
    const audit = { log: auditLog } as unknown as AuditService;
    const dataSource = overrides.dataSource ?? ({ transaction: vi.fn() } as unknown as DataSource);
    // Задача 10: хук автоперевода при создании — мок, очередь не дёргаем.
    const translations = {
      scheduleTranslate: overrides.translationsSchedule ?? vi.fn(),
    } as unknown as TranslationService;
    const svc = new CatalogAdminService(
      overrides.countries ?? mockRepo(),
      overrides.periods ?? mockRepo(),
      overrides.categories ?? mockRepo(),
      overrides.plateTypes ?? mockRepo(),
      overrides.attributeDefs ?? mockRepo(),
      overrides.groups ?? mockRepo(),
      mockRepo(),
      dataSource,
      audit,
      translations,
    );
    return { svc, audit: { log: auditLog }, translations };
  }

  it('createCountry: slug явный и свободен → сохранение + audit.log(create)', async () => {
    const countries = mockRepo({
      findOne: vi.fn(async () => null),
      create: vi.fn((x: unknown) => x),
      save: vi.fn(async (x: object) => ({ id: 42, ...x })),
    });
    const { svc, audit, translations } = makeAdmin({ countries });
    const saved = await svc.createCountry({ slug: 'testland', nameRu: 'Тест' }, 7);
    expect(saved.id).toBe(42);
    expect(audit.log).toHaveBeenCalledWith(7, 'create', 'country', 42, { slug: 'testland' });
    // Задача 10: создание страны ставит название в очередь автоперевода.
    expect(translations.scheduleTranslate).toHaveBeenCalledWith('country', 42, 'name', 'Тест');
  });

  it('createCountry: slug занят → 409, аудит не пишется', async () => {
    const countries = mockRepo({ findOne: vi.fn(async () => ({ id: 1, slug: 'testland' })) });
    const { svc, audit } = makeAdmin({ countries });
    await expect(svc.createCountry({ slug: 'testland' }, 7)).rejects.toThrow(/уже используется/);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('createCategory: nameEn опущен → дефолт от nameRu (колонка NOT NULL, иначе 500)', async () => {
    const categories = mockRepo({
      findOne: vi.fn(async () => null),
      create: vi.fn((x: unknown) => x),
      save: vi.fn(async (x: object) => ({ id: 9, ...x })),
    });
    const { svc } = makeAdmin({ categories });
    const saved = await svc.createCategory({ nameRu: 'Гражданские', slug: 'civil' }, 7);
    expect((saved as { nameEn: string }).nameEn).toBe('Гражданские');
  });

  it('setRarity: rarityManual=true + audit.log(set_rarity)', async () => {
    const type = { id: 5, slug: 't-1', rarity: 1, rarityManual: false };
    const plateTypes = mockRepo({ findOne: vi.fn(async () => type), save: vi.fn(async (x: unknown) => x) });
    const { svc, audit } = makeAdmin({ plateTypes });
    const saved = await svc.setRarity(5, 9, 7);
    expect(saved.rarityManual).toBe(true);
    expect(saved.rarity).toBe(9);
    expect(audit.log).toHaveBeenCalledWith(7, 'set_rarity', 'plate_type', 5, { rarity: 9 });
  });

  it('updatePlateType: реально изменённое managed-поле → merge в editedFields', async () => {
    const type = {
      id: 5,
      slug: 't-1',
      region: 'Москва',
      attrsJsonb: { description: 'старое описание' },
      sourceRef: 'https://wlp/x#GI',
      editedFields: ['sourceRef'], // прежняя отметка сохраняется (merge, не замена)
    };
    const plateTypes = mockRepo({ findOne: vi.fn(async () => type), save: vi.fn(async (x: unknown) => x) });
    const { svc } = makeAdmin({ plateTypes });
    const saved = await svc.updatePlateType(
      5,
      { region: 'Питер', attrsJsonb: { description: 'новое описание' }, sourceRef: 'https://wlp/x#GI' },
      7,
    );
    const edited = saved.editedFields ?? [];
    // region и attrsJsonb реально изменились → в editedFields; sourceRef не менялся
    // (в dto то же значение) → остался только как прежняя отметка; дублей нет.
    expect(edited).toEqual(expect.arrayContaining(['region', 'attrsJsonb', 'sourceRef']));
    expect(new Set(edited).size).toBe(edited.length);
    // Механизм защиты: повторный импорт не перетирает editedFields-поля.
    expect(applyImportUpdate(saved as never, { region: 'импорт', attrsJsonb: { description: 'импорт' } })).toEqual({});
  });

  it('updatePlateType: значение не изменилось / поле вне managed-списка → editedFields не растёт', async () => {
    const type = { id: 5, slug: 't-1', region: 'Москва', form: 'rect', editedFields: null };
    const plateTypes = mockRepo({ findOne: vi.fn(async () => type), save: vi.fn(async (x: unknown) => x) });
    const { svc } = makeAdmin({ plateTypes });
    const saved = await svc.updatePlateType(5, { region: 'Москва', form: 'square' }, 7);
    expect(saved.editedFields).toBeNull();
  });

  it('createPlateType: явная rarity → rarityManual=true (автопересчёт не перетрёт)', async () => {
    const periods = mockRepo({ findOne: vi.fn(async () => ({ id: 1, countryId: 1 })) });
    const categories = mockRepo({ findOne: vi.fn(async () => ({ id: 2, slug: 'civil' })) });
    const plateTypes = mockRepo({
      findOne: vi.fn(async () => null), // slug свободен
      create: vi.fn((x: unknown) => x),
      save: vi.fn(async (x: unknown) => ({ id: 9, ...(x as object) })),
    });
    const { svc } = makeAdmin({ periods, categories, plateTypes });
    const saved = await svc.createPlateType({ periodId: 1, typeCategoryId: 2, slug: 't-new', rarity: 5 }, 7);
    expect(saved.rarityManual).toBe(true);
    expect(saved.rarity).toBe(5);
  });

  it('updatePlateType {rarity:5} → rarityManual=true; повторный пересчёт ручной тип НЕ трогает', async () => {
    const type = { id: 5, slug: 't-1', rarity: null, rarityManual: false };
    const plateTypes = mockRepo({ findOne: vi.fn(async () => type), save: vi.fn(async (x: unknown) => x) });
    const { svc } = makeAdmin({ plateTypes });
    const saved = await svc.updatePlateType(5, { rarity: 5 }, 7);
    expect(saved.rarityManual).toBe(true);
    expect(saved.rarity).toBe(5);

    // Эмуляция повторного пересчёта: manual-тип RarityService пропускает до любых UPDATE.
    const execute = vi.fn(async () => ({ affected: 0 }));
    const updateChain: Record<string, unknown> = {};
    for (const m of ['update', 'set', 'where', 'andWhere']) updateChain[m] = () => updateChain;
    updateChain.execute = execute;
    const selectChain: Record<string, unknown> = {};
    for (const m of ['select', 'addSelect', 'where', 'andWhere', 'groupBy']) selectChain[m] = () => selectChain;
    selectChain.getRawMany = async () => [];
    const raritySvc = new RarityService(
      // createQueryBuilder подключён: если manual-фильтр когда-то сломается, UPDATE дойдёт до execute.
      { find: vi.fn(async () => [saved]), createQueryBuilder: vi.fn(() => updateChain) } as never,
      { createQueryBuilder: vi.fn(() => selectChain) } as never,
    );
    await raritySvc.recountTypes([5]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('deleteCategory: системная категория → 400, аудит не пишется', async () => {
    const categories = mockRepo({ findOne: vi.fn(async () => ({ id: 1, slug: 'civil', isSystem: true })) });
    const { svc, audit } = makeAdmin({ categories });
    await expect(svc.deleteCategory(1, 7)).rejects.toThrow(BadRequestException);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('deleteGroup: члены+группа одной транзакцией, затем audit.log(delete)', async () => {
    const group = { id: 3, slug: 'eu' };
    const groups = mockRepo({ findOne: vi.fn(async () => group) });
    const manager = {
      delete: vi.fn(async () => ({ affected: 1 })),
      remove: vi.fn(async () => undefined),
    };
    const dataSource = {
      transaction: vi.fn(async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager)),
    } as unknown as DataSource;
    const { svc, audit } = makeAdmin({ groups, dataSource });

    await expect(svc.deleteGroup(3, 7)).resolves.toEqual({ deleted: true });
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(manager.delete).toHaveBeenCalledWith(CountryGroupMemberEntity, { groupId: 3 });
    expect(manager.remove).toHaveBeenCalledWith(group);
    expect(audit.log).toHaveBeenCalledWith(7, 'delete', 'country_group', 3, { slug: 'eu' });
  });

  it('deleteGroup: группа не найдена → 404, транзакция не открывается', async () => {
    const dataSource = { transaction: vi.fn() } as unknown as DataSource;
    const { svc } = makeAdmin({ dataSource });
    await expect(svc.deleteGroup(99, 7)).rejects.toThrow(NotFoundException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('updatePeriod: явные null очищают годы/название (админ может править любое поле)', async () => {
    const period = { id: 3, countryId: 1, fromYear: 1900, toYear: 1950, titleRu: 'Период', titleEn: 'Period' };
    const periods = mockRepo({ findOne: vi.fn(async () => period), save: vi.fn(async (x: unknown) => x) });
    const { svc, audit } = makeAdmin({ periods });
    const saved = await svc.updatePeriod(3, { fromYear: null, toYear: null, titleRu: null }, 7);
    expect(saved.fromYear).toBeNull();
    expect(saved.toYear).toBeNull();
    expect(saved.titleRu).toBeNull();
    // Нетронутые поля не трогаем: titleEn остался прежним.
    expect(saved.titleEn).toBe('Period');
    expect(audit.log).toHaveBeenCalledWith(7, 'update', 'period', 3, {
      fields: ['fromYear', 'toYear', 'titleRu'],
    });
  });

  it('updatePlateType: regionEn применяется к сущности (парная локаль region)', async () => {
    const type = { id: 5, slug: 't-1', region: 'Москва', regionEn: null };
    const plateTypes = mockRepo({ findOne: vi.fn(async () => type), save: vi.fn(async (x: unknown) => x) });
    const { svc } = makeAdmin({ plateTypes });
    const saved = await svc.updatePlateType(5, { regionEn: 'Moscow Oblast' }, 7);
    expect(saved.regionEn).toBe('Moscow Oblast');
  });

  // listCategories/getCategory удалены из админ-сервиса (чтение категорий —
  // в публичном CatalogController, задача 12); остаются listGroups/listAttributeDefs.
  it('listGroups/listAttributeDefs: отдают find() репозиториев', async () => {
    const groups = [{ id: 2, slug: 'eu' }];
    const defs = [{ id: 3, key: 'year' }];
    const { svc } = makeAdmin({
      groups: mockRepo({ find: vi.fn(async () => groups) }),
      attributeDefs: mockRepo({ find: vi.fn(async () => defs) }),
    });
    await expect(svc.listGroups()).resolves.toEqual(groups);
    await expect(svc.listAttributeDefs()).resolves.toEqual(defs);
  });
});

describe('AdminGuard (src/auth/admin.guard.ts)', () => {
  const ctx = (user?: { role?: string }) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as never;

  it('admin → pass (true)', () => {
    expect(new AdminGuard().canActivate(ctx({ role: 'admin' }))).toBe(true);
  });

  it('user → 403 ForbiddenException', () => {
    expect(() => new AdminGuard().canActivate(ctx({ role: 'user' }))).toThrow(ForbiddenException);
  });

  it('без req.user → 403 ForbiddenException', () => {
    expect(() => new AdminGuard().canActivate(ctx(undefined))).toThrow(ForbiddenException);
  });
});

// ── Перестройка каталога «Континент → Страна» (решение 2026-12-27) ─────────

describe('continent-meta (src/catalog/continent-meta.ts)', () => {
  it('normalizeContinentCode: NULL/пусто/general/неизвестный → other; реальные коды проходят', () => {
    expect(normalizeContinentCode(null)).toBe('other');
    expect(normalizeContinentCode(undefined)).toBe('other');
    expect(normalizeContinentCode('')).toBe('other');
    expect(normalizeContinentCode('general')).toBe('other');
    expect(normalizeContinentCode('zz')).toBe('other');
    expect(normalizeContinentCode('eu')).toBe('eu');
    expect(normalizeContinentCode('am')).toBe('am');
  });

  it('mergeContinentCounts: ровно CONTINENTS.length записей в фиксированном порядке, пустые — нули', () => {
    const res = mergeContinentCounts([{ code: 'eu', count: 68 }], []);
    expect(res).toHaveLength(CONTINENTS.length);
    expect(res.map((c) => c.code)).toEqual(CONTINENTS.map((c) => c.code));
    expect(res.find((c) => c.code === 'eu')).toMatchObject({ nameRu: 'Европа', countriesCount: 68, typesCount: 0 });
    expect(res.find((c) => c.code === 'am')).toMatchObject({ nameRu: 'Америки', nameEn: 'Americas', countriesCount: 0 });
    expect(res.every((c) => c.nameRu.length > 0 && c.nameEn.length > 0)).toBe(true);
  });

  it('merge: general+NULL сворачиваются в other; типы считаются независимо от стран', () => {
    const res = mergeContinentCounts(
      [
        { code: 'eu', count: 68 },
        { code: null, count: 14 },
        { code: 'general', count: 4 },
      ],
      [{ code: 'eu', count: 250 }],
    );
    const byCode = Object.fromEntries(res.map((c) => [c.code, c]));
    expect(byCode.eu).toMatchObject({ countriesCount: 68, typesCount: 250 });
    expect(byCode.other).toMatchObject({ countriesCount: 18, typesCount: 0 });
    expect(byCode.af).toMatchObject({ countriesCount: 0, typesCount: 0 });
  });

  it('merge: неизвестный код БД сворачивается в other (контракт API стабилен)', () => {
    const res = mergeContinentCounts([{ code: 'zz', count: 3 }], [{ code: 'zz', count: 9 }]);
    const other = res.find((c) => c.code === 'other')!;
    expect(other.countriesCount).toBe(3);
    expect(other.typesCount).toBe(9);
  });
});

describe('CatalogService.getContinents/getCountries?continent= (mock-репозитории)', () => {
  // Порядок конструктора CatalogService: countries, periods, plateTypes, instances, typeCategories.
  it('getContinents: два GROUP BY сводятся в счётчики; строковые cnt (bigint из БД) → числа', async () => {
    const countriesQb = mockQb({
      rawMany: [{ code: 'eu', cnt: '68' }, { code: null, cnt: '14' }, { code: 'general', cnt: '4' }],
    });
    const typesQb = mockQb({ rawMany: [{ code: 'eu', cnt: '250' }] });
    const svc = new CatalogService(
      mockRepo({ createQueryBuilder: vi.fn(() => countriesQb) }),
      mockRepo(),
      mockRepo({ createQueryBuilder: vi.fn(() => typesQb) }),
      mockRepo(),
      mockRepo(),
    );
    const res = await svc.getContinents();
    expect(res).toHaveLength(CONTINENTS.length);
    expect(res.find((c) => c.code === 'eu')).toMatchObject({ countriesCount: 68, typesCount: 250 });
    expect(res.find((c) => c.code === 'other')).toMatchObject({ countriesCount: 18, typesCount: 0 });
  });

  it('getCountries("eu"): условие c.continent = :continent с параметром', async () => {
    const qb = mockQb({ rawMany: [] });
    const svc = new CatalogService(mockRepo({ createQueryBuilder: vi.fn(() => qb) }), mockRepo(), mockRepo(), mockRepo(), mockRepo());
    await svc.getCountries('eu');
    expect(qb.calls).toContainEqual({ method: 'andWhere', args: ['c.continent = :continent', { continent: 'eu' }] });
  });

  it('getCountries(other/general): ветка IS NULL/пусто/general', async () => {
    for (const code of ['other', 'general']) {
      const qb = mockQb({ rawMany: [] });
      const svc = new CatalogService(mockRepo({ createQueryBuilder: vi.fn(() => qb) }), mockRepo(), mockRepo(), mockRepo(), mockRepo());
      await svc.getCountries(code);
      const clause = qb.calls.find((c) => c.method === 'andWhere')?.args[0];
      expect(String(clause)).toContain('IS NULL');
      expect(String(clause)).toContain("'general'");
    }
  });

  it('getCountries: неизвестный код → BadRequestException; без параметра — фильтра нет', async () => {
    const svc = new CatalogService(mockRepo(), mockRepo(), mockRepo(), mockRepo(), mockRepo());
    await expect(svc.getCountries('zz')).rejects.toThrow(BadRequestException);

    const qb = mockQb({ rawMany: [] });
    const svc2 = new CatalogService(mockRepo({ createQueryBuilder: vi.fn(() => qb) }), mockRepo(), mockRepo(), mockRepo(), mockRepo());
    await svc2.getCountries();
    expect(qb.calls.filter((c) => c.method === 'andWhere')).toHaveLength(0);
  });
});

/**
 * DTO каталога — «админ правит любое поле»: nullable-очистка периодов и
 * regionEn типа. Валидация как в рантайме: plainToInstance (transform:true)
 * + validateSync; ValidationPipe глобально с whitelist/transform (main.ts).
 */
describe('DTO catalog — очистка полей и regionEn', () => {
  it('UpdatePeriodDto: явные null годов/названий проходят и остаются null (@IsOptional пропускает null)', () => {
    const dto = plainToInstance(UpdatePeriodDto, {
      fromYear: null,
      toYear: null,
      titleRu: null,
      titleEn: null,
    });
    expect(validateSync(dto)).toEqual([]);
    expect(dto.fromYear).toBeNull();
    expect(dto.toYear).toBeNull();
    expect(dto.titleRu).toBeNull();
    expect(dto.titleEn).toBeNull();
  });

  it('UpdatePeriodDto: строковый год трансформируется в число; нечисловой → ошибка валидации', () => {
    const ok = plainToInstance(UpdatePeriodDto, { fromYear: '1991' });
    expect(validateSync(ok)).toEqual([]);
    expect(ok.fromYear).toBe(1991);

    const bad = plainToInstance(UpdatePeriodDto, { fromYear: 'abc' });
    expect(validateSync(bad).map((e) => e.property)).toContain('fromYear');
  });

  it('Create/UpdatePlateTypeDto: regionEn ≤128 проходит; длиннее → ошибка; пустой UpdatePlateTypeDto валиден', () => {
    const ok = plainToInstance(UpdatePlateTypeDto, { regionEn: 'Moscow Oblast' });
    expect(validateSync(ok)).toEqual([]);

    const tooLong = plainToInstance(CreatePlateTypeDto, {
      periodId: 1,
      typeCategoryId: 2,
      regionEn: 'x'.repeat(129),
    });
    expect(validateSync(tooLong).map((e) => e.property)).toContain('regionEn');

    const empty = plainToInstance(UpdatePlateTypeDto, {});
    expect(validateSync(empty)).toEqual([]);
  });
});
