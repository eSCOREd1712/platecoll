/**
 * Чистая сборка условий фильтрации списка типов номеров (GET /api/catalog/types).
 * Алиасы соответствуют CatalogService.getTypes:
 *   t = plate_type, p = period, c = country (через период), cat = type_category.
 * Фильтр по стране идёт через join Period (у PlateType нет country_id).
 */
export interface TypeListFilters {
  /** slug или числовой id страны. */
  country?: string;
  period?: number;
  /** slug или числовой id категории. */
  category?: string;
  form?: 'rect' | 'square' | 'other';
  region?: string;
  rarityMin?: number;
  rarityMax?: number;
  /** Текстовый поиск (по slug и region, регистронезависимый LIKE contains). */
  q?: string;
}

export interface BuiltTypeFilters {
  /** AND-объединяемые условия для qb.where(). */
  conditions: string[];
  params: Record<string, unknown>;
}

const NUMERIC_RE = /^\d+$/;

function isFilled(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export function buildTypeFilters(f: TypeListFilters): BuiltTypeFilters {
  const conditions: string[] = [];
  const params: Record<string, unknown> = {};

  if (isFilled(f.country)) {
    if (NUMERIC_RE.test(f.country)) {
      conditions.push('c.id = :country');
      params.country = Number(f.country);
    } else {
      conditions.push('c.slug = :country');
      params.country = f.country;
    }
  }
  if (f.period !== undefined && f.period !== null) {
    conditions.push('t.periodId = :period');
    params.period = f.period;
  }
  if (isFilled(f.category)) {
    if (NUMERIC_RE.test(f.category)) {
      conditions.push('cat.id = :category');
      params.category = Number(f.category);
    } else {
      conditions.push('cat.slug = :category');
      params.category = f.category;
    }
  }
  if (isFilled(f.form)) {
    conditions.push('t.form = :form');
    params.form = f.form;
  }
  if (isFilled(f.region)) {
    conditions.push('t.region = :region');
    params.region = f.region;
  }
  if (f.rarityMin !== undefined && f.rarityMin !== null) {
    conditions.push('t.rarity >= :rarityMin');
    params.rarityMin = f.rarityMin;
  }
  if (f.rarityMax !== undefined && f.rarityMax !== null) {
    conditions.push('t.rarity <= :rarityMax');
    params.rarityMax = f.rarityMax;
  }
  if (isFilled(f.q)) {
    // LOWER+LIKE вместо ILIKE: ILIKE отсутствует в SQLite (dev-БД), LOWER работает везде.
    conditions.push('(LOWER(t.slug) LIKE LOWER(:q) OR LOWER(t.region) LIKE LOWER(:q))');
    params.q = `%${f.q}%`;
  }

  return { conditions, params };
}
