import { describe, expect, it, vi } from 'vitest';
import { RarityService, RARITY_CONFIG, computeRarity } from '../../src/rarity/rarity.service';
import type { PlateTypeEntity } from '../../src/catalog/entities/plate-type.entity';

/**
 * Unit-тесты авто-редкости (задача 09): формула clamp(10 - floor(log2(owners+1)*2), 0, 10),
 * пропуск rarity_manual=true (в т.ч. гонка override×пересчёт — условный UPDATE с guard),
 * «0 владельцев → 10» только при пересчёте (NULL старт), батч без N+1 и асинхронная
 * очередь scheduleRecount. БД не дёргаем — мок-репозитории.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Записанный execute() UPDATE-цепочки: set-значения и условия where/andWhere. */
interface ExecEntry {
  values: Record<string, unknown>;
  conds: Array<{ sql: string; params?: unknown }>;
}

/**
 * Chainable query-builder mock: select-сторона (getRawMany → rows) и update-сторона
 * (update/set/where/andWhere/execute); каждый execute пишется в execLog, если задан.
 */
function mockQb(rows: Array<Record<string, unknown>> = [], execLog?: ExecEntry[]): AnyRepo {
  const qb: Record<string, unknown> = {};
  for (const m of ['select', 'addSelect', 'groupBy', 'addGroupBy', 'leftJoin']) {
    qb[m] = () => qb;
  }
  qb.getRawMany = async () => rows;
  let cur: { values: Record<string, unknown>; conds: Array<{ sql: string; params?: unknown }> } = {
    values: {},
    conds: [],
  };
  qb.update = () => qb;
  qb.set = (values: Record<string, unknown>) => {
    cur.values = values;
    return qb;
  };
  qb.where = (sql: string, params?: unknown) => {
    cur.conds.push({ sql, params });
    return qb;
  };
  qb.andWhere = (sql: string, params?: unknown) => {
    cur.conds.push({ sql, params });
    return qb;
  };
  qb.execute = async () => {
    execLog?.push({ values: { ...cur.values }, conds: [...cur.conds] });
    cur = { values: {}, conds: [] };
  };
  return qb;
}

/** id целевого типа из записанного UPDATE (параметр :id условия where). */
function updatedId(e: ExecEntry): number {
  const cond = e.conds.find((c) => (c.params as { id?: number } | undefined)?.id != null);
  return Number((cond?.params as { id: number }).id);
}

/** ids целевых типов всех записанных UPDATE. */
function updatedIds(log: ExecEntry[]): number[] {
  return log.map(updatedId);
}

/** Репозиторий plate_type: find/create/save под captured-ассерты. */
function typesRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    find: vi.fn(async () => [] as PlateTypeEntity[]),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => x),
    createQueryBuilder: vi.fn(() => mockQb()),
    ...overrides,
  };
}

function makeService(types: AnyRepo, instanceRows: Array<Record<string, unknown>> = []) {
  const instances = { createQueryBuilder: vi.fn(() => mockQb(instanceRows)) };
  const svc = new RarityService(types, instances as never);
  return { svc, instances };
}

/** Один тик event loop: дожидаемся выполнения setImmediate-очереди scheduleRecount. */
const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

describe('computeRarity (формула architecture §5.2)', () => {
  // owners → балл по формуле clamp(10 - floor(log2(owners+1)*2), 0, 10):
  // 0→10, 1→8, 2→7 (log2(3)*2≈3.17→floor 3), 3→6, 4→6, 7→4, 15→2, 31→0, дальше clamp.
  const cases: Array<[number, number]> = [
    [0, 10],
    [1, 8],
    [2, 7],
    [3, 6],
    [4, 6],
    [7, 4],
    [15, 2],
    [31, 0],
    [63, 0],
    [1_000_000, 0],
  ];

  it.each(cases)('owners=%i → %i', (owners, expected) => {
    expect(computeRarity(owners)).toBe(expected);
  });

  it('монотонно не растёт с числом владельцев', () => {
    let prev = computeRarity(0);
    for (let owners = 1; owners <= 200; owners += 1) {
      const value = computeRarity(owners);
      expect(value).toBeLessThanOrEqual(prev);
      prev = value;
    }
  });

  it('конфиг: максимум шкалы 10, множитель логарифма 2', () => {
    expect(RARITY_CONFIG.scaleMax).toBe(10);
    expect(RARITY_CONFIG.logStep).toBe(2);
  });
});

describe('RarityService.recountTypes', () => {
  /** types repo с логированием UPDATE-цепочек: find → rows, createQueryBuilder → qb с execLog. */
  function trackingTypes(rows: PlateTypeEntity[], execLog: ExecEntry[]): AnyRepo {
    return typesRepo({
      find: vi.fn(async () => rows),
      createQueryBuilder: vi.fn(() => mockQb([], execLog)),
    });
  }

  it('NULL до пересчёта: первый пересчёт при 0 владельца ставит 10 (условный UPDATE с guard)', async () => {
    const type = { id: 1, rarity: null, rarityManual: false } as PlateTypeEntity;
    const execLog: ExecEntry[] = [];
    const types = trackingTypes([type], execLog);
    const { svc } = makeService(types); // нет строк экземпляров → owners=0
    await svc.recountTypes([1]);
    expect(execLog).toHaveLength(1);
    expect(execLog[0].values).toEqual({ rarity: 10 });
    expect(updatedIds(execLog)).toEqual([1]);
    // Защита гонки override×пересчёт: запись только для не-manual типа.
    expect(execLog[0].conds.some((c) => /"rarityManual"\s*=\s*FALSE/i.test(c.sql))).toBe(true);
    expect(types.save).not.toHaveBeenCalled();
  });

  it('рост владельцев снижает балл: 3 владельца → 6 (было 10)', async () => {
    const type = { id: 1, rarity: 10, rarityManual: false } as PlateTypeEntity;
    const execLog: ExecEntry[] = [];
    const types = trackingTypes([type], execLog);
    const { svc } = makeService(types, [{ plateTypeId: '1', owners: '3' }]);
    await svc.recountTypes([1]);
    expect(execLog[0]?.values).toEqual({ rarity: 6 });
  });

  it('гонка override×пересчёт: manual-тип в списке → значение НЕ перетирается (UPDATE только не-manual)', async () => {
    // Эмуляция: между чтением и записью setRarity включил rarityManual у типа 1.
    // Условный UPDATE не должен затронуть manual-тип — его балл остаётся ручным.
    const manual = { id: 1, rarity: 3, rarityManual: true } as PlateTypeEntity;
    const auto = { id: 2, rarity: null, rarityManual: false } as PlateTypeEntity;
    const execLog: ExecEntry[] = [];
    const types = trackingTypes([manual, auto], execLog);
    const { svc } = makeService(types, [
      { plateTypeId: '1', owners: '9' }, // авто-формула дала бы здесь 0 — перетирать нельзя
      { plateTypeId: '2', owners: '0' },
    ]);
    await svc.recountTypes([1, 2]);
    expect(updatedIds(execLog)).toEqual([2]); // UPDATE только для id=2
    expect(execLog[0].values).toEqual({ rarity: 10 });
    expect(manual.rarity).toBe(3); // ручной балл сохранён
  });

  it('значение не изменилось → записи нет', async () => {
    // owners=1 → 8; тип уже имеет rarity=8.
    const type = { id: 1, rarity: 8, rarityManual: false } as PlateTypeEntity;
    const execLog: ExecEntry[] = [];
    const types = trackingTypes([type], execLog);
    const { svc } = makeService(types, [{ plateTypeId: '1', owners: '1' }]);
    await svc.recountTypes([1]);
    expect(execLog).toHaveLength(0);
  });

  it('батч без N+1: один SELECT типов + один GROUP BY-счётчик на пачку', async () => {
    const rows = [1, 2, 3].map((id) => ({ id, rarity: null, rarityManual: false })) as PlateTypeEntity[];
    const execLog: ExecEntry[] = [];
    const types = trackingTypes(rows, execLog);
    const { svc, instances } = makeService(types, [
      { plateTypeId: '1', owners: '0' },
      { plateTypeId: '2', owners: '2' },
    ]);
    await svc.recountTypes([1, 2, 3]);
    expect(types.find).toHaveBeenCalledTimes(1);
    expect(instances.createQueryBuilder).toHaveBeenCalledTimes(1);
    // Тип 3 без экземпляров → owners=0 → 10; тип 2 → owners=2 → 7; тип 1 → owners=0 → 10.
    const byId = new Map<number, number>(execLog.map((e) => [updatedId(e), e.values.rarity as number]));
    expect(byId.get(2)).toBe(7);
    expect(byId.get(3)).toBe(10);
    expect(execLog).toHaveLength(3);
  });
});

describe('RarityService.fullRecount (ночной)', () => {
  it('один агрегирующий запрос; типы с 0 владельцев получают 10, manual пропускается', async () => {
    const aggQb = mockQb([
      { plateTypeId: '1', rarity: null, rarityManual: false, owners: '0' },
      { plateTypeId: '2', rarity: 5, rarityManual: true, owners: '4' },
      { plateTypeId: '3', rarity: 10, rarityManual: false, owners: '1' }, // owners=1 → 8 ≠ 10 → обновить
    ]);
    const execLog: ExecEntry[] = [];
    let calls = 0;
    // Первый createQueryBuilder — агрегирующий SELECT, последующие — UPDATE-цепочки с логом.
    const types = typesRepo({
      createQueryBuilder: vi.fn(() => (calls++ === 0 ? aggQb : mockQb([], execLog))),
    });
    const { svc } = makeService(types);
    await svc.fullRecount();
    expect(types.createQueryBuilder).toHaveBeenCalledTimes(3); // 1 SELECT + 2 UPDATE
    expect(updatedIds(execLog)).toEqual([1, 3]);
    expect(execLog.map((e) => e.values)).toEqual([{ rarity: 10 }, { rarity: 8 }]); // manual (id=2) не тронут
    expect(execLog.every((e) => e.conds.some((c) => /"rarityManual"/i.test(c.sql)))).toBe(true);
  });

  it('ошибка запроса пробрасывается наверх (фоновые вызовы логируют сами)', async () => {
    const types = typesRepo({
      createQueryBuilder: vi.fn(() => {
        throw new Error('db down');
      }),
    });
    const { svc } = makeService(types);
    await expect(svc.fullRecount()).rejects.toThrow('db down');
  });
});

describe('RarityService.scheduleRecount (асинхронный триггер)', () => {
  it('дедупликация и батч: несколько вызовов → один пересчёт пачкой Id', async () => {
    const types = typesRepo(); // find → [] → ранний выход, счётчики не нужны
    const { svc } = makeService(types);
    svc.scheduleRecount(1);
    svc.scheduleRecount(1);
    svc.scheduleRecount(2);
    await flushAsync();
    expect(types.find).toHaveBeenCalledTimes(1);
    const whereArg = (types.find.mock.calls[0] as Array<{ where: { id: { _value: number[] } } }>)[0].where;
    expect([...whereArg.id._value].sort()).toEqual([1, 2]);
  });

  it('ошибка пересчёта не всплывает в вызывающий код, логируется', async () => {
    const types = typesRepo({ find: vi.fn(async () => { throw new Error('boom'); }) });
    const { svc } = makeService(types);
    const errorLog = vi.fn();
    (svc as unknown as { logger: { error: ReturnType<typeof vi.fn> } }).logger = { error: errorLog };
    svc.scheduleRecount(7);
    await flushAsync();
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});