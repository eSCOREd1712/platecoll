import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  continentFromPagePath,
  extractYears,
  mapSectionToCategory,
  parseCountryPage,
  parseIndexLinks,
  parseRegionPage,
  selectTypeSections,
} from '../../src/import/wlp-parser';
import {
  extractHost,
  isIpLiteral,
  isPrivateIp,
  pinnedLookup,
  ssrfRejection,
} from '../../src/import/safe-fetch';
import {
  ImportApplyService,
  applyImportUpdate,
  detectImageContentType,
  photoFileKey,
} from '../../src/import/import-apply.service';
import {
  resolvePhotoMode,
  writePhotoManifest,
  type PhotoManifestEntry,
} from '../../src/import/photo-manifest';
import { ImportJobService } from '../../src/import/import-job.service';
import { ImportSourceService } from '../../src/import/import-source.service';
import { WorldLicensePlatesAdapter } from '../../src/import/adapters/worldlicenseplates.adapter';
import { FixtureAdapter } from '../../src/import/adapters/fixture.adapter';
import type { AdapterFetchContext } from '../../src/import/adapters/adapter.interface';
import type { ImportSourceEntity } from '../../src/import/entities/import-source.entity';
import type { ImportJobEntity } from '../../src/import/entities/import-job.entity';
import type { PlateTypeEntity } from '../../src/catalog/entities/plate-type.entity';
import type { Repository } from 'typeorm';

/**
 * Unit-тесты импорта (задача 04): парсер WLP на research-фикстурах
 * (docs/research/*.html), SSRF-валидаторы, dedup-ключ фото, защита
 * edited_fields, claim-логика джоб. Без сети и без БД.
 */

const RESEARCH = path.resolve(__dirname, '../../../../docs/research');
const readFixture = (name: string) => fs.readFileSync(path.join(RESEARCH, name), 'utf8');

// ─────────────────────────── парсер WLP ───────────────────────────

describe('parseIndexLinks (docs/research/idx.html)', () => {
  const links = parseIndexLinks(readFixture('idx.html'));

  it('извлекает страницы стран/территорий с названиями', () => {
    expect(links.length).toBeGreaterThan(500);
    const russia = links.find((l) => l.page === 'world/EU_RUSS.html');
    expect(russia).toBeDefined();
    expect(russia!.name).toBe('RUSSIA');
    expect(russia!.former).toBe(false);
  });

  it('курсив <i> — признак former/непризнанной сущности (Aden Colony)', () => {
    const aden = links.find((l) => l.page === 'world/AS_YEM1.html');
    expect(aden).toBeDefined();
    expect(aden!.former).toBe(true);
  });

  it('дедуп по странице: якоря нескольких территорий на одной странице — одна запись', () => {
    const bahamas = links.filter((l) => l.page === 'world/AT_BAH2.html');
    expect(bahamas.length).toBe(1); // Abaco (#AB) и Acklins (#AC) — одна страница
  });

  it('только world/|usa/|general/ префиксы', () => {
    expect(links.every((l) => /^(world|usa|general)\//.test(l.page))).toBe(true);
    expect(links.some((l) => l.page.startsWith('#'))).toBe(false);
  });
});

describe('parseRegionPage (docs/research/world_EU.html)', () => {
  const links = parseRegionPage(readFixture('world_EU.html'));

  it('COUNTRIES → status=current', () => {
    const albania = links.find((l) => l.name === 'ALBANIA');
    expect(albania).toBeDefined();
    expect(albania!.status).toBe('current');
  });

  it('FORMER COUNTRIES → status=former', () => {
    const czecho = links.find((l) => l.name === 'CZECHOSLOVAKIA');
    expect(czecho).toBeDefined();
    expect(czecho!.status).toBe('former');
  });

  it('OTHER TERRITORIES → status=territory', () => {
    const gibraltar = links.find((l) => l.name === 'Gibraltar');
    expect(gibraltar).toBeDefined();
    expect(gibraltar!.status).toBe('territory');
  });
});

describe('parseCountryPage (docs/research/world_EU_RUSS.html)', () => {
  const page = parseCountryPage(readFixture('world_EU_RUSS.html'));

  it('h1 → название страны; хлебные крошки → континент', () => {
    expect(page.name).toBe('RUSSIA');
    expect(page.continent).toBe('eu'); // Home > Europe > Russia
  });

  it('секция #GI: заголовок, год-эвристика, фото jpglps', () => {
    const gi = page.sections.find((s) => s.title === 'Private and Commercial');
    expect(gi).toBeDefined();
    expect(gi!.anchor).toBe('GI');
    expect(gi!.fromYear).toBe(1993); // «1993 series issued...»
    expect(gi!.toYear).toBeNull();
    expect(gi!.photos).toContain('../jpglps/EU_RUSS_GI.jpg');
  });

  it('секция #CD (Diplomatic Corps) — h3-подсекция сфото', () => {
    const cd = page.sections.find((s) => s.title === 'Diplomatic Corps');
    expect(cd).toBeDefined();
    expect(cd!.level).toBe(3);
    expect(cd!.photos).toContain('../jpglps/EU_RUSS_OT-CD.jpg');
  });

  it('дочерняя запись Tatarstan: годы «from around 1992 ... until 1994»', () => {
    const ta = page.sections.find((s) => s.title === 'Tatarstan');
    expect(ta).toBeDefined();
    expect(ta!.fromYear).toBe(1992);
    expect(ta!.toYear).toBe(1994);
  });

  it('Country Information: ISO/oval/capital/location', () => {
    expect(page.info.iso).toBe('RU');
    expect(page.info.oval).toBe('RUS');
    expect(page.info.capital).toContain('Moskva');
    expect(page.info.location).toContain('Europe');
  });

  it('selectTypeSections: типы — h2/h3-секции без служебных и контейнеров', () => {
    const types = selectTypeSections(page.sections).map((s) => s.title);
    expect(types).toContain('Private and Commercial');
    expect(types).toContain('Diplomatic Corps');
    expect(types).toContain('Government, Official, Police');
    expect(types).toContain('Military');
    expect(types).toContain('Tatarstan');
    // Не-типы:
    expect(types).not.toContain('Plate History');
    expect(types).not.toContain('Country Information');
    expect(types).not.toContain('Credits');
    // «Non-Passenger/Other» — контейнер для h3 (CD/G/M), сам типом не считается.
    expect(types).not.toContain('Non-Passenger/Other');
  });
});

describe('эвристики парсера', () => {
  it('extractYears: первый год → from; «until YYYY» → to', () => {
    expect(extractYears('1993 series issued to private vehicles')).toEqual({
      fromYear: 1993,
      toYear: null,
    });
    expect(extractYears('issued from around 1992. displayed until 1994.')).toEqual({
      fromYear: 1992,
      toYear: 1994,
    });
    expect(extractYears('no years here')).toEqual({ fromYear: null, toYear: null });
  });

  it('mapSectionToCategory: заголовок → slug системной категории', () => {
    expect(mapSectionToCategory('Diplomatic Corps')).toBe('diplomatic');
    expect(mapSectionToCategory('Military')).toBe('military');
    expect(mapSectionToCategory('Government, Official, Police')).toBe('police');
    expect(mapSectionToCategory('Private and Commercial')).toBe('civil');
  });

  it('continentFromPagePath: префикс страницы → код континента', () => {
    expect(continentFromPagePath('world/EU_RUSS.html')).toBe('eu');
    expect(continentFromPagePath('world/AS_AFGH.html')).toBe('as');
    expect(continentFromPagePath('usa/AI_VTAB.html')).toBe('am');
    expect(continentFromPagePath('general/XX_UN.html')).toBe('general');
    expect(continentFromPagePath('other/X.html')).toBeNull();
  });
});

describe('WorldLicensePlatesAdapter (на фикстурах, без сети)', () => {
  it('точечный scope: idx.html → страница страны → records', async () => {
    const idxHtml = readFixture('idx.html');
    const russHtml = readFixture('world_EU_RUSS.html');
    const ctx: AdapterFetchContext = {
      sourceUrl: 'https://worldlicenseplates.example/',
      scope: 'EU_RUSS',
      fetchPage: async (url) => (url.endsWith('idx.html') ? idxHtml : russHtml),
      fetchImage: async () => null,
      resolve: (base, href) => new URL(href, base).toString(),
    };
    const result = await new WorldLicensePlatesAdapter().run(ctx);
    expect(result.errors).toEqual([]);
    expect(result.countries).toHaveLength(1);
    const russia = result.countries[0];
    expect(russia.nameEn).toBe('RUSSIA');
    expect(russia.continent).toBe('eu');
    expect(russia.status).toBe('current');
    // Типы: GI + CD + G + M + Tatarstan + Russian Mining Community.
    expect(russia.types.length).toBeGreaterThanOrEqual(5);
    const gi = russia.types.find((t) => t.title === 'Private and Commercial');
    expect(gi!.categorySlug).toBe('civil');
    expect(gi!.fromYear).toBe(1993);
    expect(gi!.sourceRef).toContain('world/EU_RUSS.html#GI');
    expect(gi!.photoUrl).toBe('https://worldlicenseplates.example/jpglps/EU_RUSS_GI.jpg');
  });

  it('недоступная страница страны → ошибка в отчёте, джоба не падает', async () => {
    const idxHtml = readFixture('idx.html');
    const ctx: AdapterFetchContext = {
      sourceUrl: 'https://worldlicenseplates.example/',
      scope: 'EU_RUSS',
      fetchPage: async (url) => {
        if (url.endsWith('idx.html')) return idxHtml;
        throw new Error('HTTP 503');
      },
      fetchImage: async () => null,
      resolve: (base, href) => new URL(href, base).toString(),
    };
    const result = await new WorldLicensePlatesAdapter().run(ctx);
    expect(result.countries).toHaveLength(0);
    expect(result.errors.length).toBe(1);
    expect(result.errors[0]).toContain('HTTP 503');
  });
});

// ─────────────────────────── Fixture-адаптер (AC-11) ───────────────────────────

describe('FixtureAdapter (локальные фикстуры test/fixtures, без HTTP)', () => {
  const FIXTURES = path.resolve(__dirname, '../fixtures');
  const idxUrl = `file://${path.join(FIXTURES, 'wlp-sample.html')}`;
  const makeCtx = (sourceUrl: string): AdapterFetchContext => ({
    sourceUrl,
    scope: null,
    // HTTP не должен вызываться вовсе — адаптер читает диск.
    fetchPage: async () => {
      throw new Error('fetchPage не должен вызываться fixture-адаптером');
    },
    fetchImage: async () => null,
    resolve: (base, href) => new URL(href, base).toString(),
  });

  it('читает фикстуру с диска: страна, типы, годы, sourceRef/photoUrl с file:// URL', async () => {
    const result = await new FixtureAdapter().run(makeCtx(idxUrl));
    expect(result.errors).toEqual([]);
    expect(result.countries).toHaveLength(1);
    const russia = result.countries[0];
    expect(russia.nameEn).toBe('RUSSIA');
    expect(russia.continent).toBe('eu'); // из пути страницы (world/EU_RUSS.html)
    expect(russia.status).toBe('current');

    const gi = russia.types.find((t) => t.title === 'Private and Commercial');
    expect(gi).toBeDefined();
    expect(gi!.categorySlug).toBe('civil');
    expect(gi!.fromYear).toBe(1993);
    expect(gi!.toYear).toBeNull();
    expect(gi!.sourceRef).toBe(`file://${path.join(FIXTURES, 'world', 'EU_RUSS.html')}#GI`);
    expect(gi!.photoUrl).toBe(`file://${path.join(FIXTURES, 'jpglps', 'EU_RUSS_GI.jpg')}`);

    const cd = russia.types.find((t) => t.title === 'Diplomatic Corps');
    expect(cd!.categorySlug).toBe('diplomatic');
    expect(cd!.fromYear).toBe(1992);
    expect(cd!.toYear).toBe(1996); // «until 1996»
  });

  it('sourceRef детерминирован: два прогона дают одинаковые ключи (идемпотентность)', async () => {
    const adapter = new FixtureAdapter();
    const r1 = await adapter.run(makeCtx(idxUrl));
    const r2 = await adapter.run(makeCtx(idxUrl));
    expect(r1.countries[0].types.map((t) => t.sourceRef)).toEqual(
      r2.countries[0].types.map((t) => t.sourceRef),
    );
  });

  it('несуществующая фикстура → ошибка (джоба падает, как при недоступном индексе)', async () => {
    await expect(new FixtureAdapter().run(makeCtx('file:///nonexistent/idx.html'))).rejects.toThrow(
      /не читается/,
    );
  });
});

// ─────────────────────────── SSRF-валидаторы ───────────────────────────

describe('SSRF-валидаторы (safe-fetch)', () => {
  const allowed = ['worldlicenseplates.com'];

  it('протокол только http(s)', () => {
    expect(ssrfRejection('ftp://worldlicenseplates.com/', allowed)).not.toBeNull();
    expect(ssrfRejection('file:///etc/passwd', allowed)).not.toBeNull();
  });

  it('IP-литералы запрещены (даже «в whitelist»)', () => {
    expect(ssrfRejection('http://127.0.0.1/x', ['127.0.0.1'])).not.toBeNull();
    expect(ssrfRejection('http://10.0.0.1/', ['10.0.0.1'])).not.toBeNull();
    expect(ssrfRejection('http://[::1]/', ['::1'])).not.toBeNull();
  });

  it('локальные имена запрещены', () => {
    expect(ssrfRejection('http://localhost/', ['localhost'])).not.toBeNull();
    expect(ssrfRejection('http://db.internal/', ['db.internal'])).not.toBeNull();
    expect(ssrfRejection('http://host.local/', ['host.local'])).not.toBeNull();
  });

  it('whitelist: чужой домен отклоняется, свой — проходит', () => {
    expect(ssrfRejection('http://evil.com/', allowed)).not.toBeNull();
    expect(ssrfRejection('https://worldlicenseplates.com/idx.html', allowed)).toBeNull();
    // Регистронезависимость.
    expect(ssrfRejection('HTTP://WorldLicensePlates.com/x', allowed)).toBeNull();
  });

  it('битый URL отклоняется', () => {
    expect(ssrfRejection('not a url', allowed)).not.toBeNull();
  });

  it('isPrivateIp: приватные/резервные диапазоны', () => {
    expect(isPrivateIp('10.1.2.3')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('172.31.255.255')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true); // metadata!
    expect(isPrivateIp('100.64.1.1')).toBe(true); // CGNAT
    expect(isPrivateIp('224.0.0.1')).toBe(true); // multicast
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('172.32.0.1')).toBe(false); // за границей /12
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true); // IPv4-mapped
    expect(isPrivateIp('2001:4860:4860::8888')).toBe(false);
  });

  it('isIpLiteral / extractHost', () => {
    expect(isIpLiteral('1.2.3.4')).toBe(true);
    expect(isIpLiteral('[::1]')).toBe(true);
    expect(isIpLiteral('example.com')).toBe(false);
    expect(extractHost('https://Example.COM/path?q=1')).toBe('example.com');
    expect(extractHost('::::broken')).toBeNull();
  });
});

// ─────────────────────────── пин DNS-адресов ───────────────────────────

describe('pinnedLookup (TOCTOU-пин: только проверенные адреса)', () => {
  const pinned = ['93.184.216.34'];

  it('all:false → один проверенный адрес (string + family)', async () => {
    const result = await new Promise<{ address?: string; family?: number }>((resolve) => {
      pinnedLookup(pinned)('example.com', { all: false }, (_err, address, family) =>
        resolve({ address: address as string, family }),
      );
    });
    expect(result).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('all:true → все проверенные адреса; приватный в пине — не «оживает»', async () => {
    const mixed = ['93.184.216.34', '2001:4860:4860::8888'];
    const result = await new Promise<Array<{ address: string; family: number }>>((resolve) => {
      pinnedLookup(mixed)('example.com', { all: true }, (_err, addresses) =>
        resolve(addresses as Array<{ address: string; family: number }>),
      );
    });
    expect(result).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2001:4860:4860::8888', family: 6 },
    ]);
  });
});

// ─────────────────────────── dedup фото ───────────────────────────

describe('dedup фото (sha256-ключ)', () => {
  it('одинаковое содержимое → одинаковый ключ; разное → разный', () => {
    const a = Buffer.from('plate-photo-bytes');
    const b = Buffer.from('plate-photo-bytes');
    const c = Buffer.from('other-photo-bytes');
    expect(photoFileKey(a, 'image/jpeg')).toBe(photoFileKey(b, 'image/jpeg'));
    expect(photoFileKey(a, 'image/jpeg')).not.toBe(photoFileKey(c, 'image/jpeg'));
    expect(photoFileKey(a, 'image/jpeg')).toMatch(/^import\/[0-9a-f]{64}\.jpg$/);
    expect(photoFileKey(a, 'image/png')).toMatch(/\.png$/);
  });

  it('detectImageContentType по магическим байтам', () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
    const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(8)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);
    expect(detectImageContentType(jpeg)).toBe('image/jpeg');
    expect(detectImageContentType(png)).toBe('image/png');
    expect(detectImageContentType(gif)).toBe('image/gif');
    expect(detectImageContentType(webp)).toBe('image/webp');
    expect(detectImageContentType(Buffer.from('junk-data-here!!'))).toBeNull();
    expect(detectImageContentType(Buffer.alloc(4))).toBeNull(); // слишком короткий
  });
});

// ─────────────────────────── защита edited_fields ───────────────────────────

describe('applyImportUpdate (edited_fields не перетираются)', () => {
  const typeWithEdits = {
    editedFields: ['referenceFileId', 'attrsJsonb'],
  } as unknown as PlateTypeEntity;

  it('поля из editedFields исключаются из патча', () => {
    const out = applyImportUpdate(typeWithEdits, {
      referenceFileId: 42,
      attrsJsonb: { description: 'x' },
      sourceRef: 'https://wlp/EU_RUSS.html#GI',
      periodId: 7,
    });
    expect(out).toEqual({
      sourceRef: 'https://wlp/EU_RUSS.html#GI',
      periodId: 7,
    });
  });

  it('без edited_fields применяются все поля патча', () => {
    const plain = {} as unknown as PlateTypeEntity;
    const out = applyImportUpdate(plain, { periodId: 1, typeCategoryId: 2 });
    expect(out).toEqual({ periodId: 1, typeCategoryId: 2 });
  });
});

describe('ImportApplyService.applyCountry — хук автоперевода (фикс дуальной проверки задачи 10)', () => {
  it('импортное описание типа НЕ ставится в очередь ru→en (WLP — EN-источник, текст native EN)', async () => {
    const translations = { scheduleTranslate: vi.fn() };
    // Страна и период уже существуют (поля совпадают с rec → без update); create только у типа; фото нет.
    const countries = {
      findOne: vi.fn(async () => ({ id: 1, nameEn: 'TESTLAND', continent: 'eu', status: 'current' })),
    };
    const periods = { findOne: vi.fn(async () => ({ id: 5 })) };
    const typeCategories = { findOne: vi.fn(async () => ({ id: 9 })) };
    const plateTypes = {
      findOne: vi.fn(async () => null), // sourceRef и slug свободны → ветка create
      create: vi.fn((x: unknown) => x),
      save: vi.fn(async (x: Record<string, unknown>) => ({ ...x, id: 77 })),
    };
    const svc = new ImportApplyService(
      countries as never,
      periods as never,
      typeCategories as never,
      plateTypes as never,
      {} as never, // files не используется (photoUrl: null)
      {} as never, // fileService не используется
      translations as never,
    );

    const res = await svc.applyCountry(
      {
        nameEn: 'TESTLAND',
        continent: 'eu',
        status: 'current',
        pageUrl: 'https://wlp/world/EU_TEST.html',
        info: {},
        types: [
          {
            anchor: '#GI',
            title: 'Private',
            categorySlug: 'civil',
            fromYear: 1993,
            toYear: null,
            description: 'EN-native description from WLP',
            photoUrl: null,
            sourceRef: 'https://wlp/world/EU_TEST.html#GI',
          },
        ],
      },
      async () => null,
    );

    expect(res.created).toBe(1);
    expect(res.errors).toHaveLength(0);
    // Решение: импортные описания уже английские — очередь НЕ ставим; RU-описание
    // заводит админ, его создание перехватит хук CatalogAdminService.createPlateType.
    expect(translations.scheduleTranslate).not.toHaveBeenCalled();
  });
});

// ─────────────────────────── claim-логика джоб ───────────────────────────

function jobRepoMock(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    findOne: vi.fn(async () => null),
    update: vi.fn(async () => ({ affected: 0 })),
    save: vi.fn(async (x) => ({ id: 1, ...x })),
    create: vi.fn((x) => x),
    find: vi.fn(async () => []),
    ...overrides,
  };
}

describe('ImportJobService.claimNext (атомарный claim через БД)', () => {
  it('кандидат есть, условный UPDATE успешен → джоба claimed', async () => {
    const claimed = { id: 5, status: 'running' } as ImportJobEntity;
    const jobs = jobRepoMock({
      // 1-й findOne — кандидат (select id), 2-й — полная запись после claim.
      findOne: vi
        .fn()
        .mockResolvedValueOnce({ id: 5 })
        .mockResolvedValueOnce(claimed),
      update: vi.fn(async () => ({ affected: 1 })),
    });
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);

    const job = await svc.claimNext();
    expect(job).toBe(claimed);
    // Условный UPDATE именно по (id, status='queued') — атомарность.
    expect(jobs.update).toHaveBeenCalledWith(
      { id: 5, status: 'queued' },
      expect.objectContaining({ status: 'running' }),
    );
  });

  it('конкурент забрал джобу (affected=0) → следующий кандидат или null', async () => {
    const jobs = jobRepoMock({
      findOne: vi
        .fn()
        .mockResolvedValueOnce({ id: 1 }) // кандидат №1 — конкурент успел
        .mockResolvedValueOnce(null), // очереди больше нет
      update: vi.fn(async () => ({ affected: 0 })),
    });
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);

    expect(await svc.claimNext()).toBeNull();
    expect(jobs.update).toHaveBeenCalledTimes(1);
  });

  it('пустая очередь → null без UPDATE', async () => {
    const jobs = jobRepoMock();
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);
    expect(await svc.claimNext()).toBeNull();
    expect(jobs.update).not.toHaveBeenCalled();
  });
});

describe('ImportJobService.recoverOnStartup / heartbeat / finish', () => {
  /**
   * Эмуляция SQL-условия recoverOnStartup: status='running' AND heartbeatAt < cutoff.
   * Возвращает affected=1 только для осиротевшей джобы (протухший heartbeat).
   */
  function orphanRecoverMock(job: { status: string; heartbeatAt: Date | null }) {
    return vi.fn(async (where: Record<string, unknown>) => {
      const op = where.heartbeatAt as { type: string; value: Date };
      const orphaned =
        job.status === where.status &&
        job.heartbeatAt !== null &&
        op.type === 'lessThan' &&
        job.heartbeatAt.getTime() < op.value.getTime();
      return { affected: orphaned ? 1 : 0 };
    });
  }

  it('осиротевшая джоба (heartbeat протух > 90с) → queued', async () => {
    const stale = { status: 'running', heartbeatAt: new Date(Date.now() - 5 * 60_000) };
    const jobs = jobRepoMock({ update: orphanRecoverMock(stale) });
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);
    expect(await svc.recoverOnStartup()).toBe(1);
    // cutoff ≈ now - 90с (порог ORPHAN_AFTER_MS).
    const calls = jobs.update.mock.calls as unknown as Array<[Record<string, unknown>]>;
    const where = calls[0][0];
    const op = where.heartbeatAt as { type: string; value: Date };
    expect(where.status).toBe('running');
    expect(op.type).toBe('lessThan');
    expect(Math.abs(op.value.getTime() - (Date.now() - 90_000))).toBeLessThan(5_000);
  });

  it('живой воркер другого слота (свежий heartbeat) → НЕ реочередуется (blue-green)', async () => {
    const fresh = { status: 'running', heartbeatAt: new Date() };
    const jobs = jobRepoMock({ update: orphanRecoverMock(fresh) });
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);
    expect(await svc.recoverOnStartup()).toBe(0);
  });

  it('heartbeat обновляет heartbeatAt; finish пишет статус+stats+finishedAt', async () => {
    const jobs = jobRepoMock();
    const svc = new ImportJobService(jobs as unknown as Repository<ImportJobEntity>, jobRepoMock() as never, {
      log: vi.fn(),
    } as never);
    await svc.heartbeat(3);
    expect(jobs.update).toHaveBeenCalledWith(3, { heartbeatAt: expect.any(Date) });
    await svc.finish(3, 'done', { created: 1 });
    expect(jobs.update).toHaveBeenCalledWith(3, {
      status: 'done',
      statsJsonb: { created: 1 },
      finishedAt: expect.any(Date),
    });
  });
});

describe('ImportJobService.create (валидация запуска)', () => {
  const sourcesWith = (source: Partial<ImportSourceEntity> | null) =>
    jobRepoMock({ findOne: vi.fn(async () => source) });

  it('нет источника → 404', async () => {
    const svc = new ImportJobService(
      jobRepoMock() as never,
      sourcesWith(null) as never,
      { log: vi.fn() } as never,
    );
    await expect(svc.create({ source_id: 9, mode: 'apply' }, 1)).rejects.toThrow(NotFoundException);
  });

  it('отключённый источник → 400 (AC задачи 04)', async () => {
    const svc = new ImportJobService(
      jobRepoMock() as never,
      sourcesWith({ id: 4, name: 'WLP', enabled: false }) as never,
      { log: vi.fn() } as never,
    );
    await expect(svc.create({ source_id: 4 }, 1)).rejects.toThrow(BadRequestException);
  });

  it('включённый источник → джоба queued, dry_run по умолчанию, аудит', async () => {
    const audit = { log: vi.fn() };
    const jobs = jobRepoMock();
    const svc = new ImportJobService(
      jobs as unknown as Repository<ImportJobEntity>,
      sourcesWith({ id: 4, name: 'WLP', enabled: true }) as never,
      audit as never,
    );
    const job = await svc.create({ source_id: 4, scope: 'eu' }, 7);
    expect(job.status).toBe('queued');
    expect(job.mode).toBe('dry_run');
    expect(jobs.create).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: 4, status: 'queued', createdBy: 7, paramsJsonb: { scope: 'eu' } }),
    );
    expect(audit.log).toHaveBeenCalledWith(7, 'create', 'import_job', expect.anything(), expect.anything());
  });
});

// ─────────────────────────── ImportSourceService ───────────────────────────

describe('ImportSourceService (admin-CRUD источников)', () => {
  it('URL-IP-литерал при создании → 400', async () => {
    const svc = new ImportSourceService(jobRepoMock() as never, { log: vi.fn() } as never);
    await expect(
      svc.create({ name: 'bad', url: 'http://127.0.0.1/', adapter: 'worldlicenseplates' }, 1),
    ).rejects.toThrow(BadRequestException);
  });

  it('создание: save + audit_log', async () => {
    const audit = { log: vi.fn() };
    const sources = jobRepoMock();
    const svc = new ImportSourceService(sources as never, audit as never);
    const created = await svc.create(
      { name: 'WLP', url: 'https://worldlicenseplates.com/', adapter: 'worldlicenseplates' },
      7,
    );
    expect(sources.save).toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(7, 'create', 'import_source', expect.anything(), expect.anything());
    expect(created.name).toBe('WLP');
  });

  it('allowedHosts: хосты включённых источников (SSRF-whitelist)', async () => {
    const sources = jobRepoMock({
      find: vi.fn(async () => [
        { url: 'https://worldlicenseplates.com/' },
        { url: 'https://www.worldlicenseplates.com/' },
        { url: 'https://avtonomer.example/' },
      ]),
    });
    const svc = new ImportSourceService(sources as never, { log: vi.fn() } as never);
    const hosts = await svc.allowedHosts();
    expect(hosts).toEqual([
      'worldlicenseplates.com',
      'www.worldlicenseplates.com',
      'avtonomer.example',
    ]);
  });
});
// ─────────────────── режим фото и манифест (задача 21) ───────────────────

describe('resolvePhotoMode (IMPORT_PHOTO_MODE)', () => {
  it('auto: S3 сконфигурирован → s3; не сконфигурирован → skip', () => {
    expect(resolvePhotoMode(undefined, true)).toBe('s3');
    expect(resolvePhotoMode('auto', true)).toBe('s3');
    expect(resolvePhotoMode(undefined, false)).toBe('skip');
    expect(resolvePhotoMode('auto', false)).toBe('skip');
  });

  it('явный skip/s3 перекрывает конфигурацию S3', () => {
    expect(resolvePhotoMode('skip', true)).toBe('skip');
    expect(resolvePhotoMode('s3', false)).toBe('s3');
  });

  it('невалидное значение → поведение auto', () => {
    expect(resolvePhotoMode('banana', true)).toBe('s3');
    expect(resolvePhotoMode('', false)).toBe('skip');
  });
});

describe('writePhotoManifest (merge по typeRef)', () => {
  let dir: string;
  const tmpFile = () => path.join(dir, 'photo-availability.json');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-manifest-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('повторный typeRef перекрывается, порядок — по первому появлению', () => {
    writePhotoManifest(tmpFile(), [
      { typeRef: 'a#1', photoUrl: 'https://wlp/a1.jpg' },
      { typeRef: 'b#2', photoUrl: 'https://wlp/b2.jpg' },
    ]);
    const manifest = writePhotoManifest(tmpFile(), [{ typeRef: 'a#1', photoUrl: 'https://wlp/a1-new.jpg' }]);
    expect(manifest.entries).toEqual([
      { typeRef: 'a#1', photoUrl: 'https://wlp/a1-new.jpg' },
      { typeRef: 'b#2', photoUrl: 'https://wlp/b2.jpg' },
    ]);
    expect(manifest.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Файл на диске совпадает с возвращённым манифестом.
    expect(JSON.parse(fs.readFileSync(tmpFile(), 'utf8'))).toEqual(manifest);
  });

  it('битый JSON / отсутствующий файл → перезапись с нуля без падения', () => {
    fs.writeFileSync(tmpFile(), '{ not json');
    const manifest = writePhotoManifest(tmpFile(), [{ typeRef: 'c#3', photoUrl: 'https://wlp/c3.jpg' }]);
    expect(manifest.entries).toEqual([{ typeRef: 'c#3', photoUrl: 'https://wlp/c3.jpg' }]);
  });
});

describe('apply без сконфигурированного S3 (skip+манифест, задача 21)', () => {
  it('записи созданы, URL уходят в манифест, ошибок нет; fetch/upload НЕ вызываются', async () => {
    // Страна/период/категория уже существуют → создаётся только тип (ветка create).
    const countries = { findOne: vi.fn(async () => ({ id: 1, nameEn: 'TESTLAND', continent: 'eu', status: 'current' })) };
    const periods = { findOne: vi.fn(async () => ({ id: 5 })) };
    const typeCategories = { findOne: vi.fn(async () => ({ id: 9 })) };
    const plateTypes = {
      findOne: vi.fn(async () => null),
      create: vi.fn((x: unknown) => x),
      save: vi.fn(async (x: Record<string, unknown>) => ({ ...x, id: 77 })),
    };
    const filesRepo = { findOne: vi.fn() };
    const fileService = { uploadFile: vi.fn() };
    const svc = new ImportApplyService(
      countries as never,
      periods as never,
      typeCategories as never,
      plateTypes as never,
      filesRepo as never,
      fileService as never,
      { scheduleTranslate: vi.fn() } as never,
    );
    // Скачивание/загрузка в S3 при skip-режиме запрещены вовсе.
    const fetchPhoto = vi.fn(async () => {
      throw new Error('fetchPhoto не должен вызываться при skip-режиме');
    });
    const entries: PhotoManifestEntry[] = [];

    const res = await svc.applyCountry(
      {
        nameEn: 'TESTLAND',
        continent: 'eu',
        status: 'current',
        pageUrl: 'https://wlp/world/EU_TEST.html',
        info: {},
        types: [
          {
            anchor: '#GI',
            title: 'Private',
            categorySlug: 'civil',
            fromYear: 1993,
            toYear: null,
            description: null,
            photoUrl: 'https://wlp/jpglps/EU_TEST_GI.jpg',
            sourceRef: 'https://wlp/world/EU_TEST.html#GI',
          },
        ],
      },
      fetchPhoto,
      (entry) => entries.push(entry),
    );

    expect(res.created).toBe(1);
    expect(res.updated).toBe(0);
    expect(res.errors).toHaveLength(0);
    expect(res.photosUploaded).toBe(0);
    // Фото не скачано и не залито — вместо этого URL в манифесте.
    expect(fetchPhoto).not.toHaveBeenCalled();
    expect(fileService.uploadFile).not.toHaveBeenCalled();
    expect(entries).toEqual([
      { typeRef: 'https://wlp/world/EU_TEST.html#GI', photoUrl: 'https://wlp/jpglps/EU_TEST_GI.jpg' },
    ]);

    // Манифест дописан и читается обратно (полный путь apply→файл).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-manifest-'));
    try {
      const file = path.join(dir, 'photo-availability.json');
      writePhotoManifest(file, entries);
      const onDisk = JSON.parse(fs.readFileSync(file, 'utf8')) as { generatedAt: string; entries: PhotoManifestEntry[] };
      expect(onDisk.entries).toEqual(entries);
      expect(onDisk.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
