import { describe, expect, it } from 'vitest';
import {
  BULK_BATCH_LIMIT,
  validateBulkIds,
  validateBulkRarityItems,
  validateBulkSize,
} from '../../src/catalog/bulk.util';

/**
 * Unit-тесты валидаторов bulk-батчей (задача 20): лимит 500, диапазоны rarity,
 * список проблемных id. Чистые функции — без БД и сети.
 */
describe('validateBulkSize (src/catalog/bulk.util.ts)', () => {
  it('пустой батч → ошибка', () => {
    expect(validateBulkSize(0)).toContain('пуст');
  });

  it(`ровно ${BULK_BATCH_LIMIT} элементов → ок`, () => {
    expect(validateBulkSize(BULK_BATCH_LIMIT)).toBeNull();
  });

  it(`${BULK_BATCH_LIMIT + 1} элементов → ошибка лимита`, () => {
    const err = validateBulkSize(BULK_BATCH_LIMIT + 1);
    expect(err).toContain(String(BULK_BATCH_LIMIT));
  });

  it('отрицательная/дробная длина → ошибка', () => {
    expect(validateBulkSize(-1)).toBeTruthy();
    expect(validateBulkSize(1.5)).toBeTruthy();
  });
});

describe('validateBulkRarityItems (src/catalog/bulk.util.ts)', () => {
  const opts = { requireRarity: true };

  it('корректные элементы → пусто', () => {
    expect(validateBulkRarityItems([{ id: 1, rarity: 0 }, { id: 2, rarity: 10 }], opts)).toEqual([]);
  });

  it('rarity вне 0..10 / не целое / строка → проблема с этим id', () => {
    const problems = validateBulkRarityItems(
      [
        { id: 1, rarity: 11 },
        { id: 2, rarity: -1 },
        { id: 3, rarity: 1.5 },
        { id: 4, rarity: '7' },
        { id: 5 },
      ],
      opts,
    );
    expect(problems).toHaveLength(5);
    expect(problems.map((p) => p.id)).toEqual([1, 2, 3, 4, 5]);
    expect(problems.every((p) => p.issue.includes('rarity'))).toBe(true);
  });

  it('некорректный id → проблема (rarity не проверяется до валидности id)', () => {
    const problems = validateBulkRarityItems(
      [{ id: 0, rarity: 5 }, { id: '7', rarity: 5 }, { id: null }, { id: -3 }],
      opts,
    );
    expect(problems).toHaveLength(4);
    expect(problems.every((p) => p.issue.includes('id'))).toBe(true);
  });

  it('override=false (requireRarity=false): rarity отсутствует — не проблема', () => {
    expect(validateBulkRarityItems([{ id: 1 }, { id: 2, rarity: 99 }], { requireRarity: false })).toEqual([]);
  });

  it('элемент-null / undefined в батче → проблема id', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const problems = validateBulkRarityItems([null as any, undefined as any], opts);
    expect(problems).toHaveLength(2);
  });
});

describe('validateBulkIds (src/catalog/bulk.util.ts)', () => {
  it('все id корректны → пусто', () => {
    expect(validateBulkIds([1, 42, 999])).toEqual([]);
  });

  it('строки/нули/отрицательные/дробные → проблемы только у них', () => {
    const problems = validateBulkIds([5, '7', 0, -2, 1.5, null]);
    expect(problems.map((p) => p.index)).toEqual([1, 2, 3, 4, 5]);
    expect(problems[0]!.id).toBe('7');
  });

  it('пустой массив → нет проблем (пустоту ловит validateBulkSize)', () => {
    expect(validateBulkIds([])).toEqual([]);
  });
});