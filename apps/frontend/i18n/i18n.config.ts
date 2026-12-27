// Опции vue-i18n (задача 10): fallback на русский, если ключа нет в текущей локали.
export default defineI18nConfig(() => ({
  legacy: false,
  fallbackLocale: 'ru',
}))
