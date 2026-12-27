<script setup lang="ts">
import CountryCard from '~/components/CountryCard.vue';
import PlateCard from '~/components/PlateCard.vue';
import CatalogFilters from '~/components/CatalogFilters.vue';

/**
 * /catalog (задача 11+15): список стран (GET /catalog/countries со счётчиками)
 * ИЛИ выдача фильтрованного GET /catalog/types при любом активном фильтре
 * (q-поиск с главной, категория/редкость/регион/форма — панель CatalogFilters,
 * все фильтры поддержаны TypeFilterQueryDto). SSR + SEO (useHead title/desc).
 */
const route = useRoute();
const { t } = useI18n();
const api = useApi();

interface CountryRow {
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  status: 'current' | 'former' | 'territory';
  typesCount: number;
}

interface TypeListItem {
  slug: string;
  region: string | null;
  rarity: number | null;
  category: { slug: string; nameRu: string; nameEn: string };
  country?: { slug: string; nameRu: string | null; nameEn: string | null } | null;
  period?: { titleRu: string | null; titleEn: string | null; fromYear: number | null; toYear: number | null } | null;
}

interface TypeListResponse {
  items: TypeListItem[];
  total: number;
}

// Активные фильтры → режим выдачи типов (иначе — список стран).
const FILTER_KEYS = ['q', 'category', 'rarityMin', 'rarityMax', 'region', 'form'] as const;
const strParam = (key: string): string =>
  typeof route.query[key] === 'string' ? String(route.query[key]).trim() : '';
const filters = computed<Record<string, string>>(() =>
  Object.fromEntries(FILTER_KEYS.map((k) => [k, strParam(k)])),
);
const hasFilters = computed(() => FILTER_KEYS.some((k) => filters.value[k]));

const { data: countries, error: countriesError } = await useAsyncData<CountryRow[]>(
  'countries-list',
  () => api.request<CountryRow[]>('/catalog/countries'),
  { default: () => [] },
);

// Выдача кейширована полным набором параметров (ключ включает все фильтры).
// Ключ — computed: смена query на том же пути (панель фильтров, navigateTo)
// не пересоздаёт setup, поэтому computed-ключ заставит useAsyncData
// пере-выполнить handler вместо рассинхрона выдача/фильтры.
const searchKey = computed(() => `type-search-${JSON.stringify(filters.value)}`);
const { data: search } = await useAsyncData<TypeListResponse | null>(
  searchKey,
  async () => {
    if (!hasFilters.value) return null;
    const qs = new URLSearchParams();
    for (const key of FILTER_KEYS) {
      const value = filters.value[key];
      if (value) qs.set(key, value);
    }
    qs.set('limit', '100');
    return api.request<TypeListResponse>(`/catalog/types?${qs.toString()}`);
  },
  { default: () => null },
);

useHead({
  title: () => t('catalog.title'),
  meta: [{ name: 'description', content: () => t('catalog.description') }],
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
      {{ $t('catalog.title') }}
    </h1>

    <!-- Панель фильтров (задача 15): q + категория/редкость/регион/форма. -->
    <CatalogFilters />

    <!-- Режим выдачи типов: любой активный фильтр. -->
    <template v-if="hasFilters">
      <div class="mt-6 flex items-baseline justify-between gap-3">
        <h2 class="text-lg font-semibold text-slate-950 dark:text-white">
          {{ $t('catalog.searchResults') }}
          <span class="ml-1 text-sm font-normal text-slate-500 dark:text-slate-400">
            {{ search?.total ?? 0 }}
          </span>
        </h2>
        <NuxtLinkLocale
          to="/catalog"
          class="text-sm text-brand-600 transition hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
        >
          ← {{ $t('catalog.title') }}
        </NuxtLinkLocale>
      </div>
      <p
        v-if="search && search.items.length === 0"
        class="mt-6 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ $t('catalog.searchEmpty') }}
      </p>
      <div
        v-else
        class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <PlateCard
          v-for="item in search?.items ?? []"
          :key="item.slug"
          :item="item"
        />
      </div>
    </template>

    <!-- Режим списка стран. -->
    <div
      v-else-if="countriesError"
      class="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>
    <div
      v-else
      class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <CountryCard
        v-for="country in countries ?? []"
        :key="country.slug"
        :country="country"
      />
    </div>
  </div>
</template>