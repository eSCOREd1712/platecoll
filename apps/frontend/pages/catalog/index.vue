<script setup lang="ts">
import PlateCard from '~/components/PlateCard.vue';
import CatalogFilters from '~/components/CatalogFilters.vue';
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * /catalog (перестройка «Континент → Страна», решение 2026-12-27): СЕТКА
 * КОНТИНЕНТОВ (GET /catalog/continents — счётчики стран/типов) ИЛИ выдача
 * фильтрованного GET /catalog/types при любом активном фильтре (q-поиск с
 * главной, категория/редкость/регион/форма — панель CatalogFilters, все
 * фильтры поддержаны TypeFilterQueryDto). Список стран переехал на
 * /catalog/continent/[code]. SSR + SEO (useHead title/desc).
 */
const route = useRoute();
const { t } = useI18n();
const api = useApi();
const loc = useLocaleName();

interface ContinentRow {
  code: string;
  nameRu: string;
  nameEn: string;
  countriesCount: number;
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

// Активные фильтры → режим выдачи типов (иначе — сетка континентов).
const FILTER_KEYS = ['q', 'category', 'rarityMin', 'rarityMax', 'region', 'form'] as const;
const strParam = (key: string): string =>
  typeof route.query[key] === 'string' ? String(route.query[key]).trim() : '';
const filters = computed<Record<string, string>>(() =>
  Object.fromEntries(FILTER_KEYS.map((k) => [k, strParam(k)])),
);
const hasFilters = computed(() => FILTER_KEYS.some((k) => filters.value[k]));

const { data: continents, error: continentsError } = await useAsyncData<ContinentRow[]>(
  'continents-list',
  () => api.request<ContinentRow[]>('/catalog/continents'),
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
          <span class="ml-1 text-sm font-normal text-slate-700 dark:text-slate-300">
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

    <!-- Режим сетки континентов (основной вид /catalog после перестройки 2026-12-27). -->
    <div
      v-else-if="continentsError"
      class="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>
    <div
      v-else
      class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      <NuxtLinkLocale
        v-for="continent in continents ?? []"
        :key="continent.code"
        :to="`/catalog/continent/${continent.code}`"
        class="surface-card group flex flex-col gap-3 p-6 transition hover:border-brand-500/60 hover:shadow-soft"
      >
        <h2 class="text-xl font-semibold uppercase text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
          {{ loc(continent.nameRu, continent.nameEn) || continent.code }}
        </h2>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700 dark:text-slate-300">
          <span>{{ $t('catalog.countriesCount', continent.countriesCount) }}</span>
          <span>{{ $t('catalog.typesCount', continent.typesCount) }}</span>
        </p>
      </NuxtLinkLocale>
    </div>
  </div>
</template>