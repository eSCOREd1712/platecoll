/**
 * Опции vue-i18n комппозера (@nuxtjs/i18n v8, задача 10): подключаются плагином
 * i18n через i18n.vueI18n = 'i18n.config'. fallbackLocale ru — если ключа нет
 * в en-словаре, покажется русский, а не путь ключа (RU-fallback по ТЗ задачи 10).
 */
export default {
  legacy: false,
  fallbackLocale: 'ru',
};