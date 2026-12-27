import { describe, expect, it, vi } from 'vitest';
import { TranslationService } from '../../src/i18n/translation.service';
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
    const svc = new TranslationService(repo, provider);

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
    const svc = new TranslationService(repo, provider);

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
    const svc = new TranslationService(repo, provider);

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
    const svc = new TranslationService(repo, provider);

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
    const svc = new TranslationService(repo, fakeProvider());

    const saved = await svc.saveAuto('country', 1, 'name', 'en', 'Auto text');
    expect(saved).toBe(false);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('строки нет / она auto → upert с source=auto', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, fakeProvider());

    expect(await svc.saveAuto('country', 1, 'name', 'en', 'Russia')).toBe(true);
    expect(repo.save).toHaveBeenCalledWith({
      entity: 'country', entityId: 1, field: 'name', lang: 'en', value: 'Russia', source: 'auto',
    });

    // Повторный автоперевод поверх своей же auto-строки — перезапись (не накопление дублей).
    const existingAuto = { id: 9, source: 'auto' } as TranslationEntity;
    const repo2 = translationsRepo({ findOne: vi.fn(async () => existingAuto) });
    const svc2 = new TranslationService(repo2, fakeProvider());
    expect(await svc2.saveAuto('country', 1, 'name', 'en', 'Russiya')).toBe(true);
    expect(repo2.save).toHaveBeenCalledTimes(1);
  });
});

describe('TranslationService.setManual — ручная правка админа', () => {
  it('новой строки нет → создаёт с source=manual (lang по умолчанию en)', async () => {
    const repo = translationsRepo();
    const svc = new TranslationService(repo, fakeProvider());

    await svc.setManual({ entity: 'country', entityId: 3, field: 'name', value: 'Тестленд' });
    expect(repo.create).toHaveBeenCalledWith({
      entity: 'country', entityId: 3, field: 'name', lang: 'en', value: 'Тестленд', source: 'manual',
    });
  });

  it('existing auto-строку переводи manual-правкой (value + source)', async () => {
    const existing = { id: 4, source: 'auto', value: 'old' } as TranslationEntity;
    const repo = translationsRepo({ findOne: vi.fn(async () => existing) });
    const svc = new TranslationService(repo, fakeProvider());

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
    const svc = new TranslationService(repo, fakeProvider());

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
    const svc = new TranslationService(repo, fakeProvider());

    await svc.getContent('country', 'en', [2, 5]);
    const where = (repo.find.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.entity).toBe('country');
    expect(where.lang).toBe('en');
    expect(where.entityId).toBeDefined(); // In([...]) — проверка структуры через TypeORM ниже не нужна
  });

  it('fallback: нет строки перевода → ключа в карте нет (фронт покажет русский)', async () => {
    const repo = translationsRepo({ find: vi.fn(async () => []) });
    const svc = new TranslationService(repo, fakeProvider());

    const res = await svc.getContent('country', 'en', [999]);
    expect(res.count).toBe(0);
    expect(res.translations['country:999:name']).toBeUndefined();
  });
});