/**
 * Адаптер Wikipedia (задача 21 п.3): кросс-чек и дополнение базы
 * «страна → система номеров» на источнике worldlicenseplates.
 *
 * Поток: категория «Category:Vehicle registration plates by country»
 * (API list=categorymembers, JSON — пагинация cmcontinue) → страницы стран
 * «Vehicle registration plates of <country>» (HTML) → секции h2/h3 = типы/
 * аспекты системы с годами (эвристика extractYears из WLP-парсера).
 *
 * Мапинг в сущности apply (дубликатов нет): страна — upsert по slug(nameEn)
 * (совпадает с WLP-именами через countryNameFromTitle), периоды — по годам,
 * типы — отдельные записи с sourceRef `wikipedia:<page>#<section>` (не
 * пересекается с WLP-URL). Фото нет (первая волна — без фото, решение
 * 2026-12-27). Подкатегории (Австралия/Канада/UK/USA: страницы по регионам)
 * пропускаются — кросс-чек на уровне стран.
 *
 * Все запросы — через ctx.fetchPage (safeFetch: SSRF-guard + троттлинг
 * ≥1.5 с/хост); ошибки страницы не валят джобу — копятся в result.errors.
 */
import { extractYears, mapSectionToCategory } from '../wlp-parser';
import {
  buildCategoryUrl,
  countryNameFromTitle,
  parseCategoryMembers,
  parseWikiCountryPage,
  wikiPageUrl,
} from '../wikipedia-parser';
import type { WikiSection } from '../wikipedia-parser';
import type {
  AdapterFetchContext,
  AdapterRunResult,
  ImportAdapter,
  ParsedCountryRecord,
  ParsedTypeRecord,
} from './adapter.interface';

/** Исторические сущности категории (статус former — иначе upsert flips country). */
const FORMER_COUNTRIES = new Set([
  'soviet union',
  'yugoslavia',
  'german democratic republic',
  'islamic state',
  'canal zone',
  "donetsk people's republic",
  "luhansk people's republic",
]);

/** Защита от бесконечной пагинации категории. */
const MAX_CATEGORY_PAGES = 10;

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Scope запуска: null/'all' — всё; иначе точечный запуск по стране
 * («Germany», полное название страницы или slug). Коды континентов не
 * поддерживаются — в категории нет континентальной разметки (см. отчёт).
 */
export function matchScope(title: string, scope: string | null): boolean {
  if (!scope || scope === 'all') return true;
  const name = countryNameFromTitle(title);
  const s = scope.toLowerCase();
  return title.toLowerCase() === s || (!!name && name.toLowerCase() === s);
}

export class WikipediaAdapter implements ImportAdapter {
  readonly name = 'wikipedia';

  async run(ctx: AdapterFetchContext): Promise<AdapterRunResult> {
    const errors: string[] = [];
    const notes: string[] = [];

    // 1. Члены категории (пагинация cmcontinue).
    const titles: string[] = [];
    let cmcontinue: string | null = null;
    let pagesFetched = 0;
    for (let page = 0; page < MAX_CATEGORY_PAGES; page++) {
      const url = buildCategoryUrl(ctx.sourceUrl, cmcontinue);
      try {
        const raw = await ctx.fetchPage(url);
        pagesFetched++;
        const parsed = parseCategoryMembers(raw);
        titles.push(...parsed.titles);
        cmcontinue = parsed.cmcontinue;
        if (!cmcontinue) break;
      } catch (e) {
        // Список категории недоступен — источник не отвечает, джоба падает.
        throw new Error(`категория ${url} недоступна: ${errMessage(e)}`);
      }
    }
    if (cmcontinue) {
      notes.push(`категория не дочитана: больше ${MAX_CATEGORY_PAGES} страниц пагинации`);
    }
    if (titles.length === 0) {
      notes.push(`в категории нет страниц стран (scope "${ctx.scope ?? 'all'}")`);
      return { pagesFetched, countries: [], errors, notes };
    }

    // 2. Страницы стран → records.
    const countries: ParsedCountryRecord[] = [];
    for (const title of titles) {
      if (!matchScope(title, ctx.scope)) continue;
      const pageUrl = wikiPageUrl(ctx.sourceUrl, title);
      try {
        const html = await ctx.fetchPage(pageUrl);
        pagesFetched++;
        countries.push(this.buildCountryRecord(title, parseWikiCountryPage(html), pageUrl));
      } catch (e) {
        errors.push(`${title}: ${errMessage(e)}`);
      }
    }
    if (countries.length === 0 && titles.length > 0) {
      notes.push('ни одна страница страны не разобрана — см. errors');
    }

    return { pagesFetched, countries, errors, notes };
  }

  private buildCountryRecord(
    title: string,
    parsed: ReturnType<typeof parseWikiCountryPage>,
    pageUrl: string,
  ): ParsedCountryRecord {
    const nameEn = countryNameFromTitle(title) ?? parsed.name ?? title;
    // sourceRef: wikipedia:<page>#<section> — страница в URL-форме (underscore).
    const pageRef = title.replace(/ /g, '_');
    const types: ParsedTypeRecord[] = parsed.sections.map((s: WikiSection) => {
      const years = extractYears(s.text);
      return {
        anchor: s.anchor,
        title: s.title,
        categorySlug: mapSectionToCategory(s.title),
        fromYear: years.fromYear,
        toYear: years.toYear,
        description: s.text,
        photoUrl: null, // первая волна без фото (решение 2026-12-27)
        sourceRef: `wikipedia:${pageRef}#${s.anchor}`,
      };
    });
    return {
      nameEn,
      // Континент в категории не размечен: у существующих стран не трогается
      // (apply обновляет continent только если он задан), у новых — null.
      continent: null,
      status: FORMER_COUNTRIES.has(nameEn.toLowerCase()) ? 'former' : 'current',
      pageUrl,
      types,
      info: {
        ...(parsed.iso ? { iso: parsed.iso } : {}),
        ...(parsed.description ? { description: parsed.description } : {}),
        ...(parsed.sources.length > 0 ? { sources: parsed.sources.join('; ') } : {}),
      },
    };
  }
}
