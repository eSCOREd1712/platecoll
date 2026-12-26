import { describe, expect, it } from 'vitest';
import { slugify } from '../../src/catalog/slug.util';
import { buildTypeFilters, TypeListFilters } from '../../src/catalog/type-filters';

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

  it('текстовый поиск q → ILIKE по slug и region с обёрткой %', () => {
    const built = buildTypeFilters({ q: '77' });
    expect(built.conditions).toEqual(['(t.slug ILIKE :q OR t.region ILIKE :q)']);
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
