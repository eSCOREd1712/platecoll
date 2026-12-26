/**
 * Адаптеры-заготовки (задача 04 п.3): avtonomer.net (советские номера) и
 * francoplaque. Источник avtonomer может быть недоступен с текущей сети —
 * по ТЗ fallback — ручное наполнение; адаптер готовится под доступное
 * зеркало/экспорт. Сейчас: успешный прогон с пустым результатом и note
 * в отчёте (источник не трогает сеть — реальный HTTP не выполняется).
 */
import type { AdapterFetchContext, AdapterRunResult, ImportAdapter } from './adapter.interface';

export class StubAdapter implements ImportAdapter {
  constructor(
    readonly name: string,
    private readonly note: string,
  ) {}

  async run(_ctx: AdapterFetchContext): Promise<AdapterRunResult> {
    return { pagesFetched: 0, countries: [], errors: [], notes: [this.note] };
  }
}

export function makeAvtonomerAdapter(): StubAdapter {
  return new StubAdapter(
    'avtonomer',
    'Адаптер avtonomer — заготовка: парсинг не реализован (источник может быть недоступен); ' +
      'наполнение — ручное или после подключения доступного зеркала/экспорта.',
  );
}

export function makeFrancoplaqueAdapter(): StubAdapter {
  return new StubAdapter(
    'francoplaque',
    'Адаптер francoplaque — заготовка: парсинг не реализован; наполнение — ручное.',
  );
}