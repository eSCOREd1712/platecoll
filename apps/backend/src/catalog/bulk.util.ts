/**
 * Общие проверки bulk-батчей (задача 20): лимит размера + валидация элементов.
 * Чистые функции без БД — юнит-тесты test/units/bulk.spec.ts.
 *
 * Семантика ошибок: НЕ бросаем исключения — возвращаем список проблем,
 * чтобы сервис мог выдать 400 со списком проблемных id (ТЗ п.3: батч
 * отклоняется целиком, частичных успехов нет).
 */

/** Максимум элементов в одном bulk-батче (ТЗ задачи 20 п.1). */
export const BULK_BATCH_LIMIT = 500;

/** Проблемный элемент батча: позиция, исходное значение id, что не так. */
export interface BulkProblem {
  index: number;
  id: unknown;
  issue: string;
}

/** Элемент bulk-редкости как пришёл из JSON (типы проверяем вручную — нужен список id). */
export interface BulkRarityItemInput {
  id?: unknown;
  rarity?: unknown;
}

/** Пустой/переполненный батч → сообщение об ошибке; иначе null. */
export function validateBulkSize(length: number): string | null {
  if (!Number.isInteger(length) || length < 1) return 'Батч пуст: ожидается хотя бы один элемент';
  if (length > BULK_BATCH_LIMIT) return `Превышен лимит батча: ${length} > ${BULK_BATCH_LIMIT}`;
  return null;
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

function isRarityValue(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10;
}

/**
 * Валидация элементов bulk-редкости. При requireRarity=true (override по умолчанию)
 * каждый элемент обязан содержать rarity 0..10; при override=false rarity игнорируется
 * (решение задачи 20: снять флаг — минимально, rarity не трогаем).
 */
export function validateBulkRarityItems(
  items: readonly BulkRarityItemInput[],
  opts: { requireRarity: boolean },
): BulkProblem[] {
  const problems: BulkProblem[] = [];
  items.forEach((item, index) => {
    const id = item?.id;
    if (!isPositiveInt(id)) {
      problems.push({ index, id, issue: 'id: положительное целое число' });
      return;
    }
    if (opts.requireRarity && !isRarityValue(item?.rarity)) {
      problems.push({ index, id, issue: 'rarity: целое число 0..10' });
    }
  });
  return problems;
}

/** Валидация массива id (bulk-delete): каждый element — положительное целое. */
export function validateBulkIds(ids: readonly unknown[]): BulkProblem[] {
  const problems: BulkProblem[] = [];
  ids.forEach((id, index) => {
    if (!isPositiveInt(id)) {
      problems.push({ index, id, issue: 'id: положительное целое число' });
    }
  });
  return problems;
}