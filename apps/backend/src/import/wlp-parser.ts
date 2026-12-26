/**
 * Парсер снимков/страниц worldlicenseplates.com (задача 04 п.3).
 *
 * Чистые функции без внешних зависимостей (без cheerio/DOM): источник —
 * старый статический HTML (см. docs/catalog-analytics.md §1), теги простые,
 * парсинг регулярками детерминирован и тестируется на фикстурах
 * docs/research/*.html.
 *
 * Эвристика периодов (catalog-analytics §1.3): годы лежат в свободном тексте
 * секций; fromYear — первый год 19xx/20xx, toYear — год после «until»,
 * иначе null (период открыт). Точное разбиение подтверждает админ.
 */

/** Ссылка из алфавитного указателя idx.html. */
export interface IndexLink {
  /** Относительный путь страницы без якоря (world/EU_RUSS.html). */
  page: string;
  /** Текст ссылки (название сущности). */
  name: string;
  /** <i>/<em> в тексте — признак former/непризнанной сущности (§1.1). */
  former: boolean;
}

/** Ссылка с региональной страницы (world_EU.html) с типологией (§1.2). */
export interface RegionLink {
  page: string;
  name: string;
  status: 'current' | 'former' | 'territory';
}

/** Секция страницы страны (h2/h3 с якорем) — кандидат в тип номера. */
export interface ParsedSection {
  anchor: string | null;
  level: 2 | 3;
  title: string;
  /** Текст секции (blockquote и прочее, теги сняты). */
  text: string;
  fromYear: number | null;
  toYear: number | null;
  /** Относительные src фото-эталонов (../jpglps/*.jpg). */
  photos: string[];
}

/** Поля Country Information (§1.3). */
export interface ParsedCountryInfo {
  iso: string | null;
  oval: string | null;
  capital: string | null;
  location: string | null;
}

export interface ParsedCountryPage {
  /** h1 — название страны. */
  name: string | null;
  /** Континент из хлебных крошек (Home > Europe > Russia). */
  continent: string | null;
  sections: ParsedSection[];
  info: ParsedCountryInfo;
}

const INDEX_LINK_RE = /<a\s[^>]*href="([^"#]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
const IMG_SRC_RE = /<img[^>]*\bsrc="([^"]+)"/gi;
const ANCHOR_RE = /<a\s+name="([^"]+)"/gi;
const HEADING_RE = /<(h2|h3)([^>]*)>([\s\S]*?)<\/\1>/gi;
const INFO_ROW_RE =
  /<b>\s*(location|capital|international oval|iso code)\s*<\/b>\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi;

/** Секции-не-типы: служебные блоки страницы (§1.3). */
const SKIP_SECTION_RE = /^(plate history|country information|credits)$/i;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Эвристика годов из текста секции (catalog-analytics §1.4):
 * fromYear — первый gặp год; toYear — год после «until», иначе null.
 */
export function extractYears(text: string): { fromYear: number | null; toYear: number | null } {
  const years = [...text.matchAll(/\b(1[89]\d{2}|20\d{2})\b/g)].map((m) => parseInt(m[0], 10));
  if (years.length === 0) return { fromYear: null, toYear: null };
  const until = text.match(/\buntil\s+(1[89]\d{2}|20\d{2})\b/i);
  return { fromYear: years[0], toYear: until ? parseInt(until[1], 10) : null };
}

/** Заголовок секции → slug системной категории (seed CatalogModule). */
export function mapSectionToCategory(title: string): string {
  const t = title.toLowerCase();
  if (t.includes('diplomat')) return 'diplomatic';
  if (t.includes('military')) return 'military';
  if (/government|official|police|customs/.test(t)) return 'police';
  return 'civil';
}

/** Путь страницы в указателе → код континента каталога (af|am|as|eu|oc|general). */
export function continentFromPagePath(page: string): string | null {
  const m = page.match(/^world\/(AF|AM|AS|EU|OC)_/i);
  if (m) return m[1].toLowerCase();
  if (/^usa\//i.test(page)) return 'am';
  if (/^general\//i.test(page)) return 'general';
  return null;
}

const CONTINENT_NAME_MAP: Record<string, string> = {
  europe: 'eu',
  africa: 'af',
  america: 'am',
  'north america': 'am',
  'south america': 'am',
  asia: 'as',
  oceania: 'oc',
  australia: 'oc',
  general: 'general',
};

/**
 * Ссылки указателя idx.html: только world/|usa/|general/, без якорей,
 * дедуп по странице (несколько территорий могут делить страницу — §1.1).
 */
export function parseIndexLinks(html: string): IndexLink[] {
  const byPage = new Map<string, IndexLink>();
  for (const m of html.matchAll(INDEX_LINK_RE)) {
    const href = m[1];
    if (!/^(world|usa|general)\//i.test(href)) continue;
    const page = href.split('#')[0];
    if (!page || byPage.has(page)) continue;
    const inner = m[2];
    byPage.set(page, {
      page,
      name: stripTags(inner),
      former: /^\s*<(i|em)\b/i.test(inner),
    });
  }
  return [...byPage.values()];
}

/**
 * Региональная страница: три блока (COUNTRIES / FORMER COUNTRIES /
 * OTHER TERRITORIES) → типология сущностей (§1.2).
 */
export function parseRegionPage(html: string): RegionLink[] {
  const result: RegionLink[] = [];
  const headings = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => ({
    pos: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
    title: stripTags(m[1]).toUpperCase(),
  }));
  for (let i = 0; i < headings.length; i++) {
    const title = headings[i].title;
    let status: RegionLink['status'] | null = null;
    if (title.includes('FORMER')) status = 'former';
    else if (title.includes('OTHER TERRITOR')) status = 'territory';
    else if (title.includes('COUNTRIES')) status = 'current';
    if (!status) continue;
    const start = headings[i].end + 1;
    const chunk = html.slice(start, i + 1 < headings.length ? headings[i + 1].pos : html.length);
    const linkRe = /<a\s[^>]*href="([^"#]+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    for (const lm of chunk.matchAll(linkRe)) {
      const name = stripTags(lm[2]);
      if (!name) continue;
      result.push({ page: lm[1].split('#')[0], name, status });
    }
  }
  return result;
}

/**
 * Страница страны: h1, хлебные крошки, секции h2/h3 с якорями,
 * годы-эвристика, фото jpglps, Country Information (§1.3).
 */
export function parseCountryPage(html: string): ParsedCountryPage {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const name = h1 ? stripTags(h1[1]) : null;

  // Хлебные крошки: Home > Europe > Russia
  let continent: string | null = null;
  const crumb = html.match(
    /<a[^>]*>\s*home\s*<\/a>\s*>\s*(?:<a[^>]*>\s*([^<]*?)\s*<\/a>\s*>\s*)?([^<]*)/i,
  );
  if (crumb) {
    const c = (crumb[1] ?? '').trim().toLowerCase();
    continent = CONTINENT_NAME_MAP[c] ?? null;
  }

  // Маркеры: якоря и заголовки в порядке следования.
  type Marker =
    | { kind: 'anchor'; pos: number; name: string }
    | { kind: 'heading'; pos: number; level: 2 | 3; title: string; bodyStart: number };
  const markers: Marker[] = [];
  for (const m of html.matchAll(ANCHOR_RE)) {
    markers.push({ kind: 'anchor', pos: m.index ?? 0, name: m[1] });
  }
  for (const m of html.matchAll(HEADING_RE)) {
    markers.push({
      kind: 'heading',
      pos: m.index ?? 0,
      level: m[1].toLowerCase() === 'h3' ? 3 : 2,
      title: stripTags(m[3]),
      bodyStart: (m.index ?? 0) + m[0].length,
    });
  }
  markers.sort((a, b) => a.pos - b.pos);

  const sections: ParsedSection[] = [];
  let pendingAnchor: string | null = null;
  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    if (marker.kind === 'anchor') {
      pendingAnchor = marker.name;
      continue;
    }
    const bodyEnd = i + 1 < markers.length ? markers[i + 1].pos : html.length;
    const bodyHtml = html.slice(marker.bodyStart, bodyEnd);
    const text = stripTags(bodyHtml);
    const years = extractYears(text);
    const photos = [...bodyHtml.matchAll(IMG_SRC_RE)]
      .map((pm) => pm[1])
      .filter((src) => /jpglps\//i.test(src));
    sections.push({
      anchor: pendingAnchor,
      level: marker.level,
      title: marker.title,
      text,
      fromYear: years.fromYear,
      toYear: years.toYear,
      photos,
    });
    pendingAnchor = null;
  }

  // Country Information: таблица свойств.
  const info: ParsedCountryInfo = { iso: null, oval: null, capital: null, location: null };
  for (const m of html.matchAll(INFO_ROW_RE)) {
    const label = m[1].toLowerCase();
    const value = stripTags(m[2]);
    if (label === 'iso code') info.iso = value.toUpperCase();
    else if (label === 'international oval') info.oval = value;
    else if (label === 'capital') info.capital = value;
    else if (label === 'location') info.location = value;
  }

  return { name, continent, sections, info };
}

/**
 * Отбор секций-типов: без служебных блоков и без секций-контейнеров
 * (h2, у которого сразу за идёт h3 — например «Non-Passenger/Other» с
 * подсекциями Diplomatic/Government/Military: типы — только подсекции).
 */
export function selectTypeSections(sections: ParsedSection[]): ParsedSection[] {
  return sections.filter((s, i) => {
    if (SKIP_SECTION_RE.test(s.title.trim())) return false;
    const next = sections[i + 1];
    if (s.level === 2 && next && next.level === 3) return false; // контейнер
    return true;
  });
}