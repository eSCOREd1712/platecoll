import { readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
  buildCategoryUrl,
  countryNameFromTitle,
  parseCategoryMembers,
  parseWikiCountryPage,
  parseWikiSections,
} from '../../src/import/wikipedia-parser';
import { matchScope, WikipediaAdapter } from '../../src/import/adapters/wikipedia.adapter';
import type { AdapterFetchContext } from '../../src/import/adapters/adapter.interface';

/**
 * Unit-тесты Wikipedia-адаптера (задача 21 п.3): парсер категори-листа
 * (API JSON) и страницы страны (HTML) на обрезанных живых фикстурах
 * (en.wikipedia.org сняты curl-ом 2026-12-28). Без сети.
 */

const FIXTURES = path.resolve(__dirname, '../fixtures');
const readFixture = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');

const CATEGORY_JSON = readFixture('wikipedia-category.json');
const GERMANY_HTML = readFixture('wikipedia-country.html');
const API_URL =
  'https://en.wikipedia.org/w/api.php?action=query&list=categorymembers&cmtitle=Category:Vehicle_registration_plates_by_country&cmlimit=500&format=json';

describe('countryNameFromTitle (мапинг в имена/slug WLP)', () => {
  it('обычный префикс', () => {
    expect(countryNameFromTitle('Vehicle registration plates of Germany')).toBe('Germany');
  });

  it('«the …» срезается, дискриминатор «(country)» снимается', () => {
    expect(countryNameFromTitle('Vehicle registration plates of the Czech Republic')).toBe(
      'Czech Republic',
    );
    expect(countryNameFromTitle('Vehicle registration plates of Georgia (country)')).toBe('Georgia');
  });

  it('алиасы → имена WLP (upsert по slug не плодит дубли стран)', () => {
    expect(countryNameFromTitle('Vehicle registration plates of the Republic of Ireland')).toBe(
      'Ireland',
    );
    expect(countryNameFromTitle('Vehicle license plates of the United States')).toBe(
      'United States of America',
    );
  });

  it('не страница страны → null', () => {
    expect(countryNameFromTitle('History of vehicle registration plates of the Philippines')).toBeNull();
    expect(countryNameFromTitle('Category:Vehicle registration plates of Australia')).toBeNull();
  });
});

describe('buildCategoryUrl (нормализация + пагинация)', () => {
  it('дополняет отсутствующие format/cmlimit', () => {
    const url = new URL(buildCategoryUrl('https://en.wikipedia.org/w/api.php?action=query&list=categorymembers&cmtitle=Category:X'));
    expect(url.searchParams.get('format')).toBe('json');
    expect(url.searchParams.get('cmlimit')).toBe('500');
  });

  it('cmcontinue добавляется и снимается', () => {
    const withToken = new URL(buildCategoryUrl(API_URL, 'ABC|123'));
    expect(withToken.searchParams.get('cmcontinue')).toBe('ABC|123');
    const without = new URL(buildCategoryUrl(withToken.toString(), null));
    expect(without.searchParams.has('cmcontinue')).toBe(false);
  });
});

describe('parseCategoryMembers (живой фрагмент ответа API)', () => {
  const parsed = parseCategoryMembers(CATEGORY_JSON);

  it('только ns=0 с префиксом страницы страны', () => {
    expect(parsed.titles).toContain('Vehicle registration plates of Germany');
    expect(parsed.titles).toContain('Vehicle license plates of the United States');
    expect(parsed.titles.every((t) => /^Vehicle (registration|license) plates of /i.test(t))).toBe(true);
    // History of… и Category: отброшены
    expect(parsed.titles.some((t) => t.startsWith('History of'))).toBe(false);
    expect(parsed.titles.some((t) => t.startsWith('Category:'))).toBe(false);
  });

  it('битый JSON — ошибка (джоба падает, источник не отвечает)', () => {
    expect(() => parseCategoryMembers('<html>oops</html>')).toThrow('не JSON');
  });
});

describe('parseWikiCountryPage (обрезанная живая страница Germany)', () => {
  const parsed = parseWikiCountryPage(GERMANY_HTML);

  it('название, ISO/код страны из infobox, описание-лид', () => {
    expect(parsed.name).toBe('Vehicle registration plates of Germany');
    expect(parsed.iso).toBe('D'); // infobox «Country code»
    expect(parsed.description).toContain('mandatory alphanumeric plates');
  });

  it('секции: якоря h2/h3, служебные отброшены, текст без тегов', () => {
    const anchors = parsed.sections.map((s) => s.anchor);
    expect(anchors).toContain('Format_and_legal_requirements');
    expect(anchors).toContain('History');
    // Служебная секция External links отброшена целиком (не тип, ссылки берутся отдельно).
    expect(anchors).not.toContain('External_links');
    const titles = parsed.sections.map((s) => s.title);
    expect(titles).not.toContain('External links');
    const history = parsed.sections.find((s) => s.anchor === 'History')!;
    expect(history.text).not.toMatch(/<[^>]+>/);
    // Периоды реформ лежат в h3-подсекциях History (гранулярность = секция).
    const nazi = parsed.sections.find((s) => s.anchor === 'Nazi_Germany')!;
    expect(nazi.text.length).toBeGreaterThan(100);
    expect(nazi.text).toMatch(/\b19\d{2}\b/);
  });

  it('внешние ссылки-первоисточники (без wikipedia.org)', () => {
    expect(parsed.sources.length).toBeGreaterThan(0);
    expect(parsed.sources.every((u) => !u.includes('wikipedia.org'))).toBe(true);
  });
});

describe('года и sourceRef типов (эвристика WLP + формат wikipedia:<page>#<section>)', () => {
  const parsed = parseWikiCountryPage(GERMANY_HTML);
  const sections = parseWikiSections(GERMANY_HTML);

  it('годы из текста секций', () => {
    expect(sections.length).toBeGreaterThan(0);
    const withYears = sections.filter((s) => /\b(19|20)\d{2}\b/.test(s.text));
    expect(withYears.length).toBeGreaterThan(0);
  });

  it('sourceRef типа = wikipedia:<page>#<anchor>', () => {
    const history = parsed.sections.find((s) => s.anchor === 'History')!;
    expect(`wikipedia:Vehicle_registration_plates_of_Germany#${history.anchor}`).toBe(
      'wikipedia:Vehicle_registration_plates_of_Germany#History',
    );
  });
});

describe('WikipediaAdapter (фикстуры, без сети)', () => {
  const makeCtx = (scope: string | null = null): AdapterFetchContext => ({
    sourceUrl: API_URL,
    scope,
    fetchPage: async (url) => {
      if (url.startsWith('https://en.wikipedia.org/w/api.php')) return CATEGORY_JSON;
      if (url.endsWith('Vehicle_registration_plates_of_Germany')) return GERMANY_HTML;
      throw new Error('HTTP 404');
    },
    fetchImage: async () => null,
    resolve: (base, href) => new URL(href, base).toString(),
  });

  it('категория → страны, недоступные страницы — в errors', async () => {
    const result = await new WikipediaAdapter().run(makeCtx());
    // pagesFetched — только успешные загрузки: API + Germany (4 страницы → errors).
    expect(result.pagesFetched).toBe(2);
    // Страницы кроме Germany фикстурой не покрыты → ошибки, джоба не падает;
    // неудачная страница НЕ попадает в countries.
    expect(result.countries.map((c) => c.nameEn)).toEqual(['Germany']);
    expect(result.errors).toHaveLength(4);
    expect(result.errors[0]).toContain('HTTP 404');
  });

  it('запись страны: status/info/sourceRef-формат, фото нет', async () => {
    const result = await new WikipediaAdapter().run(makeCtx());
    const germany = result.countries.find((c) => c.nameEn === 'Germany')!;
    expect(germany.status).toBe('current');
    expect(germany.continent).toBeNull();
    expect(germany.pageUrl).toBe('https://en.wikipedia.org/wiki/Vehicle_registration_plates_of_Germany');
    expect(germany.info.iso).toBe('D');
    expect(germany.types.length).toBeGreaterThan(0);
    const history = germany.types.find((t) => t.anchor === 'History')!;
    expect(history.sourceRef).toMatch(/^wikipedia:Vehicle_registration_plates_of_Germany#/);
    expect(history.categorySlug).toBe('civil');
    expect(history.photoUrl).toBeNull();
    // Пагинации нет: категория в одном ответе, cmcontinue=null.
    expect(result.notes).toEqual([]);
  });

  it('точечный scope по имени страны', async () => {
    const result = await new WikipediaAdapter().run(makeCtx('Germany'));
    expect(result.countries).toHaveLength(1);
    expect(result.countries[0].nameEn).toBe('Germany');
  });

  it('недоступная категория — джоба падает сразу', async () => {
    const ctx: AdapterFetchContext = {
      ...makeCtx(),
      fetchPage: async () => {
        throw new Error('HTTP 503');
      },
    };
    await expect(new WikipediaAdapter().run(ctx)).rejects.toThrow('категория');
  });

  it('matchScope: точный title/имя, без континентальных кодов', () => {
    expect(matchScope('Vehicle registration plates of Germany', 'germany')).toBe(true);
    expect(matchScope('Vehicle registration plates of Germany', null)).toBe(true);
    expect(matchScope('Vehicle registration plates of Germany', 'eu')).toBe(false);
  });
});
