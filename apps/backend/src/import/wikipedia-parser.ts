/**
 * Парсер Wikipedia для кросс-чека каталога (задача 21 п.3).
 *
 * Источник: en.wikipedia.org — категория «Category:Vehicle registration
 * plates by country» (API action=query&list=categorymembers, JSON) и страницы
 * стран «Vehicle registration plates of <country>» (HTML).
 *
 * Извлекается: название страны (из заголовка страницы), ISO/код страны из
 * infobox (если есть), краткое описание системы (лид-абзацы), периоды реформ
 * (годы из текста секций — та же эвристика extractYears, что в WLP),
 * ссылки на первоисточники (внешние ссылки страницы).
 *
 * Чистые функции без DOM: разметка MediaWiki стабильна, парсинг регулярками
 * детерминирован и тестируется на обрезанных живых фикстурах.
 */

/** Страница категории (API) → member с ns=0 и нужным префиксом. */
export interface WikiCategoryParse {
  /** Заголовки страниц стран («Vehicle registration plates of X»). */
  titles: string[];
  /** Токен пагинации из response.continue (null — категория кончилась). */
  cmcontinue: string | null;
}

/** Секция страницы страны (h2/h3 с id — якорь = тип/аспект системы). */
export interface WikiSection {
  anchor: string;
  title: string;
  /** Текст секции (теги сняты, пробелы схлопнуты). */
  text: string;
}

/** Разобранная страница страны. */
export interface WikiCountryPage {
  name: string | null;
  /** Код страны из infobox («Country code»/«ISO code») или null. */
  iso: string | null;
  /** Лид-абзацы до первой секции (краткое описание системы). */
  description: string | null;
  /** Внешние ссылки на первоисточники (absolute URL, без wikipedia.org). */
  sources: string[];
  sections: WikiSection[];
}

/** Префиксы страниц стран в категории (ns=0): registration + license-вариант США. */
const TITLE_PREFIX_RE = /^Vehicle (?:registration|license) plates of (.+)$/i;

/** Имена страниц → единый nameEn (совпадающий со slug из WLP, см. upsertCountry). */
const NAME_ALIASES: Record<string, string> = {
  // WLP: «IRELAND» / «UNITED STATES OF AMERICA»
  'republic of ireland': 'Ireland',
  'united states': 'United States of America',
};

/**
 * Заголовок страницы категории → имя страны или null (не страница страны:
 * «History of vehicle registration plates of…» и подкатегории отсекаются).
 * «the …» срезается, дискриминаторы «(country)» снимаются, алиасы мапятся.
 */
export function countryNameFromTitle(title: string): string | null {
  const m = title.match(TITLE_PREFIX_RE);
  if (!m) return null;
  const name = m[1]
    .replace(/^the\s+/i, '')
    .replace(/\s+\([^)]*\)\s*$/, '')
    .trim();
  if (!name) return null;
  return NAME_ALIASES[name.toLowerCase()] ?? name;
}

/**
 * URL запроса списка категории: нормализация — гарантирует format=json и
 * cmlimit=500 (независимо от того, как источник заведён в админке),
 * добавляет/заменяет cmcontinue при пагинации.
 */
export function buildCategoryUrl(sourceUrl: string, cmcontinue?: string | null): string {
  const url = new URL(sourceUrl);
  if (!url.searchParams.has('format')) url.searchParams.set('format', 'json');
  if (!url.searchParams.has('cmlimit')) url.searchParams.set('cmlimit', '500');
  if (cmcontinue) url.searchParams.set('cmcontinue', cmcontinue);
  else url.searchParams.delete('cmcontinue');
  return url.toString();
}

/** Страница страны по заголовку: <origin>/wiki/<Title_with_underscores>. */
export function wikiPageUrl(sourceUrl: string, title: string): string {
  const origin = new URL(sourceUrl).origin;
  return `${origin}/wiki/${title.replace(/ /g, '_')}`;
}

/**
 * Список членов категории (живой фрагмент ответа API — фикстура
 * test/fixtures/wikipedia-category.json): ns=0 с префиксом страницы страны,
 * подкатегории (ns=14) и служебные страницы («History of…») отбрасываются.
 */
export function parseCategoryMembers(raw: string): WikiCategoryParse {
  let json: {
    query?: { categorymembers?: Array<{ ns: number; title: string }> };
    continue?: { cmcontinue?: string };
  };
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error('ответ API категории — не JSON');
  }
  const members = json.query?.categorymembers ?? [];
  const titles = members
    .filter((m) => m.ns === 0 && TITLE_PREFIX_RE.test(m.title))
    .map((m) => m.title);
  return { titles, cmcontinue: json.continue?.cmcontinue ?? null };
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Заголовок секции: h2/h3 с id (векторный скин) — якорь + текст. */
const HEADING_RE = /<h([23])[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h\1>/gi;
/** Границы секций: любой h2/h3 (с id или без). */
const ANY_HEADING_RE = /<h[23][\s>]/gi;
/** Служебные секции Wikipedia — не типы номеров. */
const SKIP_SECTION_RE =
  /^(see also|references|external links|further reading|notes|bibliography|sources|citations|gallery|explanatory notes|works cited)$/i;
/** Лимит текста описания/секции в записи (объём отчёта джобы). */
const MAX_TEXT = 1500;

function infoboxIso(html: string): string | null {
  const box = html.match(/<table class="[^"]*infobox[^"]*"[^>]*>[\s\S]*?<\/table>/i);
  if (!box) return null;
  for (const m of box[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) {
    const label = stripTags(m[1]).toLowerCase();
    if (label.includes('country code') || label.includes('iso')) {
      return stripTags(m[2]) || null;
    }
  }
  return null;
}

function leadDescription(html: string): string | null {
  // Лид — абзацы от конца infobox (или начала документа) до первой h2.
  const boxEnd = html.match(/<table class="[^"]*infobox[^"]*"[^>]*>[\s\S]*?<\/table>/i);
  const tail = boxEnd ? html.slice(boxEnd.index! + boxEnd[0].length) : html;
  const firstH2 = tail.search(/<h2[\s>]/i);
  const lead = firstH2 >= 0 ? tail.slice(0, firstH2) : tail;
  const parts = [...lead.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);
  if (parts.length === 0) return null;
  const text = parts.join(' ');
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function externalSources(html: string): string[] {
  const urls = new Set<string>();
  for (const m of html.matchAll(/<a\s[^>]*href="(https?:\/\/[^"]+)"[^>]*>/gi)) {
    let host: string | null = null;
    try {
      host = new URL(m[1]).hostname.toLowerCase();
    } catch {
      continue; // битый href — не первоисточник
    }
    if (host.endsWith('wikipedia.org') || host.endsWith('wikimedia.org')) continue;
    urls.add(m[1]);
    if (urls.size >= 10) break;
  }
  return [...urls];
}

/** Секции → якорь/заголовок/текст (служебные отброшены). */
export function parseWikiSections(html: string): WikiSection[] {
  const headings = [...html.matchAll(HEADING_RE)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
    anchor: m[2],
    title: stripTags(m[3]),
  }));
  const stops = [...html.matchAll(ANY_HEADING_RE)].map((m) => m.index ?? 0);
  const sections: WikiSection[] = [];
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i];
    if (SKIP_SECTION_RE.test(h.title)) continue;
    // Конец секции — первый любой h2/h3 после конца заголовка.
    const stop = stops.find((p) => p > h.end);
    const chunk = html.slice(h.end, stop ?? html.length);
    const text = stripTags(chunk);
    if (!text) continue;
    sections.push({
      anchor: h.anchor,
      title: h.title,
      text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    });
  }
  return sections;
}

/** Страница страны «Vehicle registration plates of X» → структурированные поля. */
export function parseWikiCountryPage(html: string): WikiCountryPage {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  return {
    name: h1 ? stripTags(h1[1]) || null : null,
    iso: infoboxIso(html),
    description: leadDescription(html),
    sources: externalSources(html),
    sections: parseWikiSections(html),
  };
}
