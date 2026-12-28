import { useUiOverrides } from '~/composables/useUiOverrides';

/**
 * Переопределения UI-строк из БД (Бэклог №1): клиент-only плагин — SSR-кадр
 * рендерится базовыми словарями i18n/locales/*.json, оверрайды накладываются
 * после hydrации и при смене локали (см. useUiOverrides).
 */
export default defineNuxtPlugin(() => {
  useUiOverrides();
});