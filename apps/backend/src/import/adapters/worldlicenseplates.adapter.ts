/**
 * Адаптер worldlicenseplates.com (основной источник, задача 04 п.3).
 *
 * Поток (docs/catalog-analytics.md §1): idx.html (алфавитный указатель)
 * → страницы стран (world/<CON>_XXX.html, usa/*, general/*) → секции h2/h3
 * с якорями = типы номеров; годы — эвристика по тексту секций; фото — ../jpglps/*.
 *
 * Ошибки отдельной страницы не валят джобу — копятся в result.errors.
 */
import {
  continentFromPagePath,
  mapSectionToCategory,
  parseCountryPage,
  parseIndexLinks,
  selectTypeSections,
} from '../wlp-parser';
import type { IndexLink, ParsedCountryPage } from '../wlp-parser';
import type {
  AdapterFetchContext,
  AdapterRunResult,
  ImportAdapter,
  ParsedCountryRecord,
  ParsedTypeRecord,
} from './adapter.interface';

const CONTINENT_SCOPES = new Set(['af', 'am', 'as', 'eu', 'oc', 'general', 'usa']);

/** Соотнести ссылку указателя со scope запуска. */
export function matchScope(page: string, scope: string | null): boolean {
  if (!scope || scope === 'all') return true;
  const s = scope.toLowerCase();
  if (CONTINENT_SCOPES.has(s)) return continentFromPagePath(page) === s;
  // Точечный запуск: имя страницы («EU_RUSS.html» или «EU_RUSS»).
  const base = page.split('/').pop() ?? '';
  return base.toLowerCase() === s || base.replace(/\.html?$/i, '').toLowerCase() === s;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Распарсенная страница страны → ParsedCountryRecord (общий билдер для
 * WLP- и fixture-адаптеров: одна и та же семантика anchor/годы/фото/sourceRef).
 */
export function buildCountryRecord(
  parsed: ParsedCountryPage,
  link: IndexLink,
  pageUrl: string,
  resolve: (base: string, href: string) => string,
): ParsedCountryRecord {
  const types: ParsedTypeRecord[] = selectTypeSections(parsed.sections).map((s) => ({
    anchor: s.anchor,
    title: s.title,
    categorySlug: mapSectionToCategory(s.title),
    fromYear: s.fromYear,
    toYear: s.toYear,
    description: s.text || null,
    photoUrl: s.photos[0] ? resolve(pageUrl, s.photos[0]) : null,
    sourceRef: `${pageUrl}${s.anchor ? `#${s.anchor}` : ''}`,
  }));
  return {
    nameEn: parsed.name || link.name,
    continent: continentFromPagePath(link.page) ?? parsed.continent,
    // Курсив в указателе — признак former/непризнанной сущности (§1.1).
    status: link.former ? 'former' : 'current',
    pageUrl,
    types,
    info: {
      ...(parsed.info.iso ? { iso: parsed.info.iso } : {}),
      ...(parsed.info.oval ? { oval: parsed.info.oval } : {}),
      ...(parsed.info.capital ? { capital: parsed.info.capital } : {}),
      ...(parsed.info.location ? { location: parsed.info.location } : {}),
    },
  };
}

export class WorldLicensePlatesAdapter implements ImportAdapter {
  readonly name = 'worldlicenseplates';

  async run(ctx: AdapterFetchContext): Promise<AdapterRunResult> {
    const errors: string[] = [];
    const notes: string[] = [];

    const indexUrl = ctx.resolve(ctx.sourceUrl, 'idx.html');
    let indexHtml: string;
    try {
      indexHtml = await ctx.fetchPage(indexUrl);
    } catch (e) {
      // Индекс недоступен — джоба падает сразу (источник не отвечает).
      throw new Error(`индекс ${indexUrl} недоступен: ${errMessage(e)}`);
    }

    const links = parseIndexLinks(indexHtml).filter((l) => matchScope(l.page, ctx.scope));
    if (links.length === 0) {
      notes.push(`scope "${ctx.scope ?? 'all'}": в указателе нет подходящих страниц`);
    }

    const countries: ParsedCountryRecord[] = [];
    let pagesFetched = 1; // idx.html
    for (const link of links) {
      const pageUrl = ctx.resolve(indexUrl, link.page);
      try {
        const html = await ctx.fetchPage(pageUrl);
        pagesFetched++;
        countries.push(buildCountryRecord(parseCountryPage(html), link, pageUrl, ctx.resolve));
      } catch (e) {
        errors.push(`${link.page}: ${errMessage(e)}`);
      }
    }

    return { pagesFetched, countries, errors, notes };
  }
}