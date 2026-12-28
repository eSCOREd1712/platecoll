/**
 * useContinentCountries — общий фетч списка стран континента.
 *
 * Используется ОДНОВРЕМЕННО страницей /catalog/continent/[code] и деревом
 * сайдбара (CatalogTree): ключ кеша общий, поэтому handler/default обязаны
 * быть идентичными у всех вызовов — иначе Nuxt предупреждает «Incompatible
 * options» и дублирует запрос. Потому фетч живёт здесь, в одном месте.
 *
 * Возвращает data | null (null — континент не выбран / ещё не разрешён).
 */
export interface CountryRow {
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  status: 'current' | 'former' | 'territory';
  typesCount: number;
}

export function useContinentCountries(continent: () => string) {
  const { locale } = useI18n();
  const api = useApi();

  const key = computed(() => {
    const c = continent();
    return c ? `continent-countries-${c}-${locale.value}` : 'continent-countries-none';
  });

  return useAsyncData<CountryRow[] | null>(
    key,
    () => {
      const c = continent();
      return c
        ? api.request<CountryRow[]>(
            `/catalog/countries?continent=${encodeURIComponent(c)}&sort=${locale.value}`,
          )
        : Promise.resolve(null);
    },
    { default: () => null },
  );
}
