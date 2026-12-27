/**
 * useLocaleName — выбор поля по текущему языку (задача 11).
 * Сущности каталога хранят nameRu/nameEn (titleRu/titleEn) парой; на en-локали
 * берём англ. значение, при его отсутствии падаем на русское (fallbackLocale ru).
 */
export function useLocaleName() {
  const { locale } = useI18n();
  return (nameRu?: string | null, nameEn?: string | null): string =>
    (locale.value === 'en' ? nameEn : nameRu) ?? nameRu ?? nameEn ?? '';
}