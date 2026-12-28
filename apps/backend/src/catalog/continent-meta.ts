/**
 * Витринные метаданные континентов каталога (перестройка «Континент → Страна»,
 * решение пользователя 2026-12-27): коды country.continent (af|am|as|eu|oc)
 * плюс виртуальный 'other' для general/NULL/артефактов импорта.
 *
 * WLP-код 'am' охватывает ОБЕ Америки (Северная+Южная — coverage дал am 226
 * стран); по решению 2026-12-27 не дробим: одна плитка «Америки»/«Americas».
 */
export interface ContinentMeta {
  code: string;
  nameRu: string;
  nameEn: string;
}

/** Фиксированный порядок витрины: 5 реальных континентов + «Прочее». */
export const CONTINENTS: readonly ContinentMeta[] = [
  { code: 'af', nameRu: 'Африка', nameEn: 'Africa' },
  { code: 'am', nameRu: 'Америки', nameEn: 'Americas' },
  { code: 'as', nameRu: 'Азия', nameEn: 'Asia' },
  { code: 'eu', nameRu: 'Европа', nameEn: 'Europe' },
  { code: 'oc', nameRu: 'Океания', nameEn: 'Oceania' },
  { code: 'other', nameRu: 'Прочее', nameEn: 'Other' },
];

/** Реальные коды country.continent (без виртуального 'other'). */
const REAL_CODES = new Set(CONTINENTS.filter((c) => c.code !== 'other').map((c) => c.code));

/**
 * Код континента для витрины: реальные коды проходят как есть;
 * NULL/''/general/неизвестный (артефакты импорта) → 'other'.
 */
export function normalizeContinentCode(code: string | null | undefined): string {
  return code && REAL_CODES.has(code) ? code : 'other';
}

/** Группа счётчиков из GROUP BY (страны или типы) по сырому коду континента. */
export interface ContinentCountGroup {
  code: string | null;
  count: number;
}

/** Запись GET /api/catalog/continents. */
export interface ContinentEntry extends ContinentMeta {
  countriesCount: number;
  typesCount: number;
}

/**
 * Чистая сборка счётчиков: страны и типы складываются по нормализованному коду;
 * неизвестные коды сворачиваются в 'other'; пустые континенты дополняются нулями.
 * Контракт: всегда ровно CONTINENTS.length записей в фиксированном порядке.
 */
export function mergeContinentCounts(
  countryGroups: ReadonlyArray<ContinentCountGroup>,
  typeGroups: ReadonlyArray<ContinentCountGroup>,
): ContinentEntry[] {
  const countries = new Map<string, number>();
  const types = new Map<string, number>();
  for (const g of countryGroups) {
    const code = normalizeContinentCode(g.code);
    countries.set(code, (countries.get(code) ?? 0) + g.count);
  }
  for (const g of typeGroups) {
    const code = normalizeContinentCode(g.code);
    types.set(code, (types.get(code) ?? 0) + g.count);
  }
  return CONTINENTS.map((meta) => ({
    ...meta,
    countriesCount: countries.get(meta.code) ?? 0,
    typesCount: types.get(meta.code) ?? 0,
  }));
}