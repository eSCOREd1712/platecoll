import { useApi } from '~/composables/useApi';

/**
 * useUiOverrides — наложение переопределений UI-строк из БД (Бэклог №1).
 *
 * Хранилище: translation entity='ui' (field = dotted-ключ, lang, source=manual);
 * базовые словари i18n/locales/*.json остаются из репо, оверрайды переживают
 * деплой (в БД). Чтение: GET /api/i18n/content?entity=ui&lang=<locale> →
 * плоская карта {dotted-ключ: значение} (только переопределённые).
 *
 * Применение: unflatten (dotted → вложенный объект) + mergeLocaleMessage —
 * vue-i18n сливает оверрайды в messages текущей локали; смена локали подхватывается
 * watcher'ом. Первый прогон — после app:mounted (рендер НЕ блокируем: стартовый
 * кадр идёт по базовым словарям, оверрайд доезжает асинхронно).
 *
 * shortcut: оверрайд кешируется на сессию по локали (повторный заход в ту же
 * локаль не перечитывает БД); правки админа видны после hard-reload — расширить
 * инвалидацией при необходимости.
 */

/** Форма $i18n (@nuxtjs/i18n v10, composition): Composer с locale-ref и merge. */
interface I18nTargetLike {
  locale: { value: string };
  mergeLocaleMessage(locale: string, messages: Record<string, unknown>): void;
}

/** {'a.b': v} → {a: {b: v}} — для mergeLocaleMessage (ключи-пути vue-i18n). */
function unflatten(map: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(map)) {
    const parts = key.split('.');
    let node = out;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      if (typeof node[seg] !== 'object' || node[seg] === null) node[seg] = {};
      node = node[seg] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = value;
  }
  return out;
}

export function useUiOverrides(): void {
  const nuxtApp = useNuxtApp();
  const api = useApi();
  /** Локали, уже слитые в messages этой сессии (merge персистентен — повтор не нужен). */
  let loadedFor: string | null = null;

  const applyTo = async (loc: string | null): Promise<void> => {
    if (!loc || loc === loadedFor) return;
    try {
      const res = await api.request<{ translations?: Record<string, string> }>('/i18n/content', {
        params: { entity: 'ui', lang: loc },
      });
      loadedFor = loc;
      const flat = res.translations ?? {};
      if (!Object.keys(flat).length) return; // нечего мерджить — остаётся база
      const target = nuxtApp.$i18n as I18nTargetLike | undefined;
      target?.mergeLocaleMessage(loc, unflatten(flat));
    } catch (e) {
      // Non-blocking: ошибка сети не ломает рендер — остаёмся на базовых словарях.
      console.error('[ui-overrides] не удалось загрузить переопределения', e);
    }
  };

  // Клиентский плагин: старт после первого рендера, далее — на каждую смену локали.
  nuxtApp.hooks.hook('app:mounted', () => {
    const target = nuxtApp.$i18n as I18nTargetLike | undefined;
    void applyTo(target?.locale?.value ?? null);
    if (target?.locale) {
      watch(
        () => target.locale.value,
        (loc) => void applyTo(loc),
      );
    }
  });
}