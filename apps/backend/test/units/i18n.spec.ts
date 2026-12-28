import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestException } from '@nestjs/common';
import {
  TRANSLATABLE_ENTITIES,
  TRANSLATABLE_FIELDS,
  TranslationService,
  type TranslatableEntity,
} from '../../src/i18n/translation.service';
import { UpsertTranslationDto } from '../../src/i18n/dto/translations.dto';
import { ContentFullService } from '../../src/i18n/content-full.service';
import type { TranslationEntity } from '../../src/i18n/entities/translation.entity';
import type { TranslationProvider } from '../../src/i18n/translation.provider';

/**
 * Unit-тесты i18n-контента (задача 10): очередь автоперевода (дедупликация
 * внутри тика setImmediate, fire-and-forget), приоритет manual над auto
 * (автоперевод НЕ перетирает ручную правку админа), disabled-провайдер
 * (ничего не пишет), ошибка перевода не блокирует остальные поля,
 * пакетное чтение (карта переводов; нет записи → нет ключа → RU-fallback).
 * БД и сеть не дёргаем — мок-репозиторий и fake-провайдер.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Репозиторий translation: findOne/find/create/save под captured-ассерты. */
function translationsRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    findOne: vi.fn(async () => null),
    find: vi.fn(async () => [] as TranslationEntity[]),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => x),
    delete: vi.fn(async () => ({ affected: 1 })),
    ...overrides,
  };
}

/** Fake-провайдер: enabled + translate с записью вызовов. */
function fakeProvider(overrides: Partial<TranslationProvider> = {}): TranslationProvider & {
  translate: ReturnType<typeof vi.fn>;
} {
  return {
    enabled: true,
    translate: vi.fn(async (text: string) => `en:${text}`),
    ...overrides,
  } as TranslationProvider & { translate: ReturnType<typeof vi.fn> };
}

/** Два прохода event loop: гарантированно доводят очередь setImmediate до конца. */
async function flush(): Promise<void> {
  await new Promise<void>((r) => setImmediate(r));
  await new Promise<void>((r) => setImmediate(r));
}

describe('TranslationService.scheduleTranslate — очередь (задача 10 п.2)', () => {
  it('дедупликация: два enqueue одного ключа → один перевод за прогон', async () => {
    const repo = translationsRepo();
    const provider = fakeProvider();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, provider);

    svc.scheduleTranslate('country', 1, 'name', 'Россия');
    svc.scheduleTranslate('country', 1, 'name', 'Россия'); // дубль того же ключа
    svc.scheduleTranslate('country', 2, 'name', 'Германия'); // другой ключ — обрабатывается
    await flush();

    expect(provider.translate).toHaveBeenCalledTimes(2);
    expect(provider.translate).toHaveBeenCalledWith('Россия', 'ru', 'en');
    expect(provider.translate).toHaveBeenCalledWith('Германия', 'ru', 'en');
    const savedValues = repo.save.mock.calls.map((c: unknown[]) => (c[0] as TranslationEntity).value);
    expect(savedValues).toEqual(['en:Россия', 'en:Германия']);
    expect(
      repo.save.mock.calls.every((c: unknown[]) => (c[0] as TranslationEntity).source === 'auto'),
    ).toBe(true);
  });

  it('пропускает: пустое значение, битый id, неизвестная сущность', async () => {
    const repo = translationsRepo();
    const provider = fakeProvider();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, provider);

    svc.scheduleTranslate('country', 1, 'name', '   '); // пусто → нечего переводить
    svc.scheduleTranslate('country', 0, 'name', 'Текст'); // id ≤ 0
    svc.scheduleTranslate('unknown_entity', 1, 'name', 'Текст'); // вне белого списка
    await flush();

    expect(provider.translate).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('disabled-провайдер (нет LIBRETRANSLATE_URL): ничего не пишет и не переводит', async () => {
    const repo = translationsRepo();
    const provider = fakeProvider({ enabled: false, translate: vi.fn() });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, provider);

    svc.scheduleTranslate('period', 7, 'title', '1932–1936');
    await flush();

    expect(provider.translate).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('ошибка перевода одного поля не блокирует остальные (лог вместо падения)', async () => {
    const repo = translationsRepo();
    const provider = fakeProvider({
      translate: vi.fn(async (text: string) => {
        if (text === 'плохой') throw new Error('provider down');
        return `en:${text}`;
      }),
    });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, provider);

    svc.scheduleTranslate('plate_type', 1, 'description', 'плохой');
    svc.scheduleTranslate('plate_type', 2, 'description', 'хороший');
    await flush();

    expect(provider.translate).toHaveBeenCalledTimes(2);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect((repo.save.mock.calls[0][0] as TranslationEntity).value).toBe('en:хороший');
  });
});

describe('TranslationService.saveAuto — приоритет manual (задача 10 п.1)', () => {
  it('существующая manual-строка НЕ перетирается автопереводом', async () => {
    const manual = { id: 5, entity: 'country', entityId: 1, field: 'name', lang: 'en', source: 'manual' } as TranslationEntity;
    const repo = translationsRepo({ findOne: vi.fn(async () => manual) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const saved = await svc.saveAuto('country', 1, 'name', 'en', 'Auto text');
    expect(saved).toBe(false);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('строки нет / она auto → upert с source=auto', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    expect(await svc.saveAuto('country', 1, 'name', 'en', 'Russia')).toBe(true);
    expect(repo.save).toHaveBeenCalledWith({
      entity: 'country', entityId: 1, field: 'name', lang: 'en', value: 'Russia', source: 'auto',
    });

    // Повторный автоперевод поверх своей же auto-строки — перезапись (не накопление дублей).
    const existingAuto = { id: 9, source: 'auto' } as TranslationEntity;
    const repo2 = translationsRepo({ findOne: vi.fn(async () => existingAuto) });
    const svc2 = new TranslationService(repo2, {} as never, {} as never, {} as never, fakeProvider());
    expect(await svc2.saveAuto('country', 1, 'name', 'en', 'Russiya')).toBe(true);
    expect(repo2.save).toHaveBeenCalledTimes(1);
  });
});

describe('TranslationService.setManual — ручная правка админа', () => {
  it('новой строки нет → создаёт с source=manual (lang по умолчанию en)', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await svc.setManual({ entity: 'country', entityId: 3, field: 'name', value: 'Тестленд' });
    expect(repo.create).toHaveBeenCalledWith({
      entity: 'country', entityId: 3, field: 'name', lang: 'en', value: 'Тестленд', source: 'manual',
    });
  });

  it('existing auto-строку переводи manual-правкой (value + source)', async () => {
    const existing = { id: 4, source: 'auto', value: 'old' } as TranslationEntity;
    const repo = translationsRepo({ findOne: vi.fn(async () => existing) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await svc.setManual({ entity: 'country', entityId: 3, field: 'name', value: 'Новое' });
    expect(existing.value).toBe('Новое');
    expect(existing.source).toBe('manual');
    expect(repo.save).toHaveBeenCalledWith(existing);
  });
});

describe('TranslationService.getContent — пакетное чтение (задача 10 п.3)', () => {
  it('карта «entity:entityId:field» → value; count по строкам', async () => {
    const rows = [
      { entity: 'country', entityId: 1, field: 'name', lang: 'en', value: 'Russia' },
      { entity: 'plate_type', entityId: 8, field: 'description', lang: 'en', value: 'Desc' },
    ] as TranslationEntity[];
    const repo = translationsRepo({ find: vi.fn(async () => rows) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.getContent(undefined, 'en');
    expect(res.lang).toBe('en');
    expect(res.count).toBe(2);
    expect(res.translations).toEqual({
      'country:1:name': 'Russia',
      'plate_type:8:description': 'Desc',
    });
  });

  it('фильтр entity + ids попадает в where запроса', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await svc.getContent('country', 'en', [2, 5]);
    const where = (repo.find.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.entity).toBe('country');
    expect(where.lang).toBe('en');
    expect(where.entityId).toBeDefined(); // In([...]) — проверка структуры через TypeORM ниже не нужна
  });

  it('fallback: нет строки перевода → ключа в карте нет (фронт покажет русский)', async () => {
    const repo = translationsRepo({ find: vi.fn(async () => []) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.getContent('country', 'en', [999]);
    expect(res.count).toBe(0);
    expect(res.translations['country:999:name']).toBeUndefined();
  });
});

// ── Фиксы дуальной проверки задачи 10 ────────────────────────────────

describe('UpsertTranslationDto — валидация value (PUT manual; фикс @Min→@MinLength)', () => {
  const base = { entity: 'country', entityId: 1, field: 'name', lang: 'en' };

  it('валидный текст проходит → PUT manual вернёт 200 (числовой @Min на строке давал 400 всегда)', () => {
    const errors = validateSync(
      plainToInstance(UpsertTranslationDto, { ...base, value: 'Manualland' }),
    );
    expect(errors).toHaveLength(0);
  });

  it('пустое значение → ошибка валидации (400)', () => {
    const errors = validateSync(
      plainToInstance(UpsertTranslationDto, { ...base, value: '' }),
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('значение длиннее 2000 символов → ошибка валидации (400)', () => {
    const errors = validateSync(
      plainToInstance(UpsertTranslationDto, { ...base, value: 'x'.repeat(2001) }),
    );
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('TranslationService.saveAuto — повторный перевод обновляет строку (фикс unique-violation)', () => {
  it('вторая saveAuto той же записи → UPDATE найденной строки с id, а не вторая вставка', async () => {
    // Мок-хранилище в духе TypeORM: save без id = INSERT, save с id = UPDATE.
    type Row = Record<string, unknown> & { id?: number };
    const store: Row[] = [];
    let nextId = 1;
    const repo = {
      findOne: vi.fn(async (opts: { where: Record<string, unknown> }) => {
        const w = opts.where;
        return (
          store.find(
            (r) =>
              r.entity === w.entity &&
              r.entityId === w.entityId &&
              r.field === w.field &&
              r.lang === w.lang,
          ) ?? null
        );
      }),
      create: vi.fn((x: unknown) => ({ ...(x as Row) })),
      save: vi.fn(async (row: Row) => {
        if (!row.id) {
          row.id = nextId++;
          store.push(row);
        }
        return row;
      }),
    };
    const svc = new TranslationService(repo as never, {} as never, {} as never, {} as never, fakeProvider());

    expect(await svc.saveAuto('country', 1, 'name', 'en', 'Russia v1')).toBe(true);
    expect(await svc.saveAuto('country', 1, 'name', 'en', 'Russia v2')).toBe(true);

    expect(store).toHaveLength(1); // второй INSERT не было (иначе unique-violation по UQ_translation_*)
    expect(store[0].value).toBe('Russia v2');
    expect(store[0].source).toBe('auto');
    // Второй save получил ту же строку С id → это UPDATE, а не новая вставка.
    const secondSaveArg = repo.save.mock.calls[1][0] as Row;
    expect(secondSaveArg.id).toBeDefined();
    expect(secondSaveArg).toBe(store[0]);
  });
});

describe('setManual — белый список пар entity→field (PUT: невалидная пара → 400)', () => {
  it.each([
    ['country', 'title'],
    ['period', 'name'],
    ['plate_type', 'name'],
    ['type_category', 'description'],
  ])('пара %s/%s вне белого списка → BadRequestException', async (entity, field) => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await expect(
      svc.setManual({ entity: entity as TranslatableEntity, entityId: 1, field, value: 'текст' }),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('белый список согласован с TRANSLATABLE_ENTITIES и содержит пары всех хуков enqueue', () => {
    expect([...Object.keys(TRANSLATABLE_FIELDS)].sort()).toEqual([...TRANSLATABLE_ENTITIES].sort());
    // Фактические вызовы scheduleTranslate: country/name, period/title,
    // type_category/name, plate_type/description — все должны быть в списке.
    expect(TRANSLATABLE_FIELDS.country).toContain('name');
    expect(TRANSLATABLE_FIELDS.period).toContain('title');
    expect(TRANSLATABLE_FIELDS.type_category).toContain('name');
    expect(TRANSLATABLE_FIELDS.plate_type).toContain('description');
  });

  it('валидная пара проходит — manual сохраняется', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const saved = await svc.setManual({
      entity: 'country',
      entityId: 1,
      field: 'name',
      value: 'Новое название',
    });
    // Сигнатура setManual теперь union (ветка ui может вернуть {deleted:true}).
    expect((saved as TranslationEntity).source).toBe('manual');
  });
});

// ── Бэклог №1: переопределения UI-строк (entity='ui') ────────────────

describe("setManual entity='ui' — валидация ключей и удаление при пустом значении", () => {
  const ui = (over: Record<string, unknown> = {}) => ({
    entity: 'ui' as const,
    entityId: 0,
    field: 'catalog.filterForm',
    lang: 'en',
    value: 'Form',
    ...over,
  });

  it.each([
    ['с пробелом', 'catalog.filter Form'],
    ['спецсимволы', 'catalog.filter-Form'],
    ['кириллица', 'ключ.значение'],
    ['пустой ключ', ''],
    ['длиннее 100', 'a'.repeat(101)],
  ])('ключ %s → BadRequest, ничего не пишется', async (_label, field) => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await expect(svc.setManual(ui({ field }))).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('значение длиннее 500 символов → BadRequest', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await expect(
      svc.setManual(ui({ value: 'x'.repeat(501) })),
    ).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('новый override → строка entityId=0, source=manual, value trimmed', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const saved = await svc.setManual(ui({ value: '  Form  ' }));
    expect(repo.create).toHaveBeenCalledWith({
      entity: 'ui', entityId: 0, field: 'catalog.filterForm', lang: 'en',
      value: 'Form', source: 'manual',
    });
    expect((saved as TranslationEntity).source).toBe('manual');
  });

  it('существующая строка → обновляет value + source (id сохраняется)', async () => {
    const existing = { id: 7, source: 'auto', value: 'Shape' } as TranslationEntity;
    const repo = translationsRepo({ findOne: vi.fn(async () => existing) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await svc.setManual(ui());
    expect(existing.value).toBe('Form');
    expect(existing.source).toBe('manual');
    expect(repo.save).toHaveBeenCalledWith(existing);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('пустое значение → удаляет строку override («Сбросить»)', async () => {
    const existing = { id: 7 } as TranslationEntity;
    const repo = translationsRepo({ findOne: vi.fn(async () => existing) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.setManual(ui({ value: '' }));
    expect(repo.delete).toHaveBeenCalledWith(7);
    expect(repo.save).not.toHaveBeenCalled();
    expect(res).toEqual({ deleted: true });
  });

  it('пустое значение без существующей строки → идемпотентный no-op', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.setManual(ui({ value: '   ' }));
    expect(repo.delete).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
    expect(res).toEqual({ deleted: true });
  });

  it('lang по умолчанию en; явный ru уходит в where', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    await svc.setManual(ui({ lang: undefined }));
    expect(repo.findOne).toHaveBeenCalledWith({
      where: { entity: 'ui', entityId: 0, field: 'catalog.filterForm', lang: 'en' },
    });
  });
});

describe("getContent/getTranslations entity='ui' — плоская карта dotted-ключей", () => {
  it('карта «field» → value (только переопределённые, без префикса entity:id)', async () => {
    const rows = [
      { entity: 'ui', entityId: 0, field: 'catalog.filterForm', lang: 'en', value: 'Form' },
      { entity: 'ui', entityId: 0, field: 'nav.home', lang: 'en', value: 'Home!' },
    ] as TranslationEntity[];
    const repo = translationsRepo({ find: vi.fn(async () => rows) });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.getContent('ui', 'en');
    expect(res.lang).toBe('en');
    expect(res.count).toBe(2);
    expect(res.translations).toEqual({ 'catalog.filterForm': 'Form', 'nav.home': 'Home!' });
    const where = (repo.find.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ entity: 'ui', lang: 'en' });
  });

  it('фильтр lang работает для ui (ru-переопределения отдельно)', async () => {
    const repo = translationsRepo({
      find: vi.fn(async (opts: { where: Record<string, unknown> }) =>
        opts.where.lang === 'ru'
          ? [{ entity: 'ui', entityId: 0, field: 'nav.home', lang: 'ru', value: 'Главная' }] as TranslationEntity[]
          : [],
      ),
    });
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, fakeProvider());

    const res = await svc.getContent('ui', 'ru');
    expect(res.translations).toEqual({ 'nav.home': 'Главная' });
  });
});

describe("UpsertTranslationDto — ветка entity='ui'", () => {
  const uiBase = { entity: 'ui', field: 'catalog.filterForm', lang: 'en' };

  it('override без entityId проходит (сервис фиксирует 0)', () => {
    const errors = validateSync(plainToInstance(UpsertTranslationDto, { ...uiBase, value: 'Form' }));
    expect(errors).toHaveLength(0);
  });

  it(`пустое значение для ui разрешено («Сбросить» = PUT value='')`, () => {
    const errors = validateSync(plainToInstance(UpsertTranslationDto, { ...uiBase, value: '' }));
    expect(errors).toHaveLength(0);
  });

  it('key длиннее 100 символов → ошибка DTO', () => {
    const errors = validateSync(
      plainToInstance(UpsertTranslationDto, { ...uiBase, field: 'a'.repeat(101), value: 'x' }),
    );
    expect(errors.length).toBeGreaterThan(0);
  });

  it('автоперевод для ui не ставится: TRANSLATABLE_FIELDS.ui пуст (skip в scheduleTranslate)', () => {
    expect(TRANSLATABLE_FIELDS.ui).toEqual([]);
  });

  it('scheduleTranslate игнорирует entity=ui (никогда не автопереводит)', async () => {
    const repo = translationsRepo();
    const provider = fakeProvider();
    const svc = new TranslationService(repo, {} as never, {} as never, {} as never, provider);

    svc.scheduleTranslate('ui', 0, 'nav.home', 'Главная');
    await flush();
    expect(provider.translate).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });
});

describe('ContentFullService.getContentFull — предзаполнение RU+EN /admin/i18n (задача A1)', () => {
  /** Строка перевода (мок, минимальный набор полей). */
  const tr = (
    entity: string,
    entityId: number,
    field: string,
    lang: string,
    value: string,
  ): TranslationEntity =>
    ({ entity, entityId, field, lang, value, source: 'manual' }) as TranslationEntity;

  /** Мок-репозитории: translation.find фильтрует по entity/field/lang; остальные — фикс-список. */
  function makeService(opts: {
    translations?: TranslationEntity[];
    countries?: unknown[];
    periods?: unknown[];
    categories?: unknown[];
    types?: unknown[];
  } = {}): ContentFullService {
    const translations = opts.translations ?? [];
    const translationRepo = {
      find: vi.fn(
        async (query: { where?: { entity?: string; field?: string; lang?: string } }) => {
          const w = query.where ?? {};
          return translations.filter(
            (r) => r.entity === w.entity && r.field === w.field && r.lang === w.lang,
          );
        },
      ),
    };
    const listRepo = (rows: unknown[]) => ({ find: vi.fn(async () => rows) });
    return new ContentFullService(
      translationRepo as never,
      listRepo(opts.countries ?? []) as never,
      listRepo(opts.periods ?? []) as never,
      listRepo(opts.categories ?? []) as never,
      listRepo(opts.types ?? []) as never,
    );
  }

  it('country: RU=nameRu; EN=перевод ?? nameEn; нет ни перевода ни колонки → null', async () => {
    const svc = makeService({
      countries: [
        { id: 1, nameRu: 'Россия', nameEn: 'Russia' },
        { id: 2, nameRu: 'Перу', nameEn: 'Peru Column' },
        { id: 3, nameRu: 'Тестленд', nameEn: null },
      ],
      translations: [tr('country', 1, 'name', 'en', 'Russia Manual')],
    });
    expect(await svc.getContentFull('country')).toEqual([
      { entityId: 1, ru: 'Россия', en: 'Russia Manual' }, // перевод перекрывает nameEn-колонку
      { entityId: 2, ru: 'Перу', en: 'Peru Column' }, // нет перевода → базовый EN-источник
      { entityId: 3, ru: 'Тестленд', en: null }, // нет перевода и нет nameEn → null
    ]);
  });

  it('period: RU=titleRu, EN=перевод ?? titleEn, countryId проставлен', async () => {
    const svc = makeService({
      periods: [
        { id: 10, countryId: 5, titleRu: '1932–1936', titleEn: '1932–1936' },
        { id: 11, countryId: 5, titleRu: '?–н.в.', titleEn: null },
      ],
      translations: [tr('period', 11, 'title', 'en', 'To present')],
    });
    expect(await svc.getContentFull('period')).toEqual([
      { entityId: 10, ru: '1932–1936', en: '1932–1936', countryId: 5 },
      { entityId: 11, ru: '?–н.в.', en: 'To present', countryId: 5 }, // перевод ?? titleEn(null)
    ]);
  });

  it('type_category: RU=nameRu, EN=перевод ?? nameEn', async () => {
    const svc = makeService({
      categories: [
        { id: 1, nameRu: 'Гражданские', nameEn: 'Civilian' },
        { id: 2, nameRu: 'Военные', nameEn: 'Military' },
      ],
      translations: [tr('type_category', 2, 'name', 'en', 'Military Manual')],
    });
    expect(await svc.getContentFull('type_category')).toEqual([
      { entityId: 1, ru: 'Гражданские', en: 'Civilian' },
      { entityId: 2, ru: 'Военные', en: 'Military Manual' },
    ]);
  });

  it('plate_type: RU=перевод lang=ru; EN=перевод lang=en ?? attrsJsonb.description; нет описания → null', async () => {
    const svc = makeService({
      types: [
        { id: 100, attrsJsonb: { description: 'Base EN description' } },
        { id: 101, attrsJsonb: null }, // нет attrsJsonb → en=null
        { id: 102, attrsJsonb: { region: 'x' } }, // нет ключа description → en=null
        { id: 103, attrsJsonb: '{"description":"Строкой attrsJsonb"}' }, // simple-json строкой
      ],
      translations: [
        tr('plate_type', 100, 'description', 'ru', 'RU описание'),
        tr('plate_type', 101, 'description', 'en', 'Manual EN'),
      ],
    });
    expect(await svc.getContentFull('plate_type')).toEqual([
      { entityId: 100, ru: 'RU описание', en: 'Base EN description' },
      { entityId: 101, ru: null, en: 'Manual EN' },
      { entityId: 102, ru: null, en: null },
      { entityId: 103, ru: null, en: 'Строкой attrsJsonb' },
    ]);
  });

  it('plate_type: EN-перевод перекрывает attrsJsonb.description (приоритет manual)', async () => {
    const svc = makeService({
      types: [{ id: 100, attrsJsonb: { description: 'Base EN description' } }],
      translations: [tr('plate_type', 100, 'description', 'en', 'Manual EN override')],
    });
    expect(await svc.getContentFull('plate_type')).toEqual([
      { entityId: 100, ru: null, en: 'Manual EN override' },
    ]);
  });
});