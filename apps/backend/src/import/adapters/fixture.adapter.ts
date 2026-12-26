/**
 * Fixture-адаптер (задача 04, AC-11): читает ЛОКАЛЬНУЮ HTML-фикстуру без
 * HTTP и прогоняет её через тот же wlp-parser, что и worldlicenseplates.
 * Назначение — детерминированная проверка идемпотентности apply (e2e
 * import-idempotent) и отладка парсера; в проде не используется.
 *
 * source.url — file:// URL или абсолютный путь к HTML-указателю фикстуры;
 * страницы стран резолвятся относительно него (как на реальном источнике:
 * указатель → world/<CODE>.html). Фото не скачиваются: рантайм-контекст
 * даёт fetchImage, который для file:// вернёт null (фото → photosSkipped).
 */
import { readFile } from 'fs/promises';
import { fileURLToPath } from 'url';
import { parseCountryPage, parseIndexLinks } from '../wlp-parser';
import { buildCountryRecord, matchScope } from './worldlicenseplates.adapter';
import type {
  AdapterFetchContext,
  AdapterRunResult,
  ImportAdapter,
  ParsedCountryRecord,
} from './adapter.interface';

/** file:// URL или обычный путь → путь в файловой системе. */
function toLocalPath(url: string): string {
  return url.startsWith('file://') ? fileURLToPath(url) : url;
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class FixtureAdapter implements ImportAdapter {
  readonly name = 'fixture';

  async run(ctx: AdapterFetchContext): Promise<AdapterRunResult> {
    const errors: string[] = [];
    const notes: string[] = [];

    const indexPath = toLocalPath(ctx.sourceUrl);
    let indexHtml: string;
    try {
      indexHtml = await readFile(indexPath, 'utf8');
    } catch (e) {
      // Фикстура не читается — джоба падает сразу (как недоступный индекс).
      throw new Error(`фикстура ${indexPath} не читается: ${errMessage(e)}`);
    }

    const links = parseIndexLinks(indexHtml).filter((l) => matchScope(l.page, ctx.scope));
    if (links.length === 0) {
      notes.push(`scope "${ctx.scope ?? 'all'}": в фикстуре нет подходящих страниц`);
    }

    const countries: ParsedCountryRecord[] = [];
    let pagesFetched = 1; // сам файл-указатель
    for (const link of links) {
      const pageUrl = ctx.resolve(ctx.sourceUrl, link.page);
      try {
        const html = await readFile(toLocalPath(pageUrl), 'utf8');
        pagesFetched++;
        countries.push(buildCountryRecord(parseCountryPage(html), link, pageUrl, ctx.resolve));
      } catch (e) {
        errors.push(`${link.page}: ${errMessage(e)}`);
      }
    }

    return { pagesFetched, countries, errors, notes };
  }
}