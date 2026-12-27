/**
 * Контракт адаптера источника импорта (задача 04 п.3; архитектура §3:
 * sources/*.ts — по источнику адаптер).
 *
 * Адаптер отвечает ТОЛЬКО за «достать и распарсить» (HTTP + парсинг в
 * нормализованные records). Запись в БД/S3, dry-run-логика и оркестрация —
 * в ImportRunnerService/ImportApplyService: так dry-run гарантированно
 * не пишет (адаптер не имеет репозиториев), а apply идемпотентен.
 */

/** Запись типа номера из парсинга (секция страницы страны). */
export interface ParsedTypeRecord {
  /** Якорь секции на странице страны (для sourceRef). */
  anchor: string | null;
  title: string;
  /** Slug системной категории (civil|diplomatic|military|police). */
  categorySlug: string;
  fromYear: number | null;
  toYear: number | null;
  description: string | null;
  /** Абсолютный URL фото-эталога или null. */
  photoUrl: string | null;
  /** Уникальный ключ записи: <pageUrl>#<anchor> — для upsert. */
  sourceRef: string;
}

/** Страна + её типы из одной страницы. */
export interface ParsedCountryRecord {
  nameEn: string;
  continent: string | null;
  status: 'current' | 'former' | 'territory';
  pageUrl: string;
  types: ParsedTypeRecord[];
  /** Country Information (iso/oval/capital/location и пр.). */
  info: Record<string, string>;
}

export interface AdapterRunResult {
  /** Сколько HTML-страниц запросил адаптер. */
  pagesFetched: number;
  countries: ParsedCountryRecord[];
  /** Ошибки на уровне страниц/фото (джоба не падает, ошибки — в отчёт). */
  errors: string[];
  notes: string[];
}

/** Контекст, который рантайм даёт адаптеру (fetch уже SSRF-защищён). */
export interface AdapterFetchContext {
  sourceUrl: string;
  /** Фильтр объёма запуска: null/'all' — всё, иначе код континента или имя страницы. */
  scope: string | null;
  /** GET HTML/JSON-страницы (текст); бросает при ошибке/отказе SSRF-guard. */
  fetchPage(url: string): Promise<string>;
  /** GET картинки (буфер) или null при ошибке; только для mode=apply. */
  fetchImage(url: string): Promise<Buffer | null>;
  /** Разрешить относительную ссылку против базы (URL/page). */
  resolve(base: string, href: string): string;
}

export interface ImportAdapter {
  readonly name: string;
  run(ctx: AdapterFetchContext): Promise<AdapterRunResult>;
}