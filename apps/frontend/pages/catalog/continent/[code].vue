<script setup lang="ts">
import CountryCard from '~/components/CountryCard.vue';
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * /catalog/continent/:code (перестройка «Континент → Страна», решение
 * 2026-12-27): страны континента (GET /catalog/countries?continent=CODE)
 * существующими CountryCard. Название/счётчики — из GET /catalog/continents.
 * SEO: title/description по континенту.
 */
const route = useRoute();
const { t, locale } = useI18n();
const api = useApi();
const loc = useLocaleName();

interface ContinentRow {
  code: string;
  nameRu: string;
  nameEn: string;
  countriesCount: number;
  typesCount: number;
}

interface CountryRow {
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  status: 'current' | 'former' | 'territory';
  typesCount: number;
}

const code = computed(() => String(route.params.code ?? ''));

// Метаданные континентов кейшируются общим ключом с /catalog (один payload на запрос).
const { data: continents } = await useAsyncData<ContinentRow[]>(
  'continents-list',
  () => api.request<ContinentRow[]>('/catalog/continents'),
  { default: () => [] },
);
const continent = computed(
  () => continents.value.find((c) => c.code === code.value) ?? null,
);

// Сортировка по локали (решение 2026-12-28): ?sort=ru|en. Ключ кейша включает
// локаль — иначе после переключения языка в кэше останется старый порядок.
const countriesKey = computed(() => `continent-countries-${code.value}-${locale.value}`);
const { data: countries, error } = await useAsyncData<CountryRow[] | null>(
  countriesKey,
  () =>
    api.request<CountryRow[]>(
      `/catalog/countries?continent=${encodeURIComponent(code.value)}&sort=${locale.value}`,
    ),
  { default: () => null },
);

const continentName = computed(() => {
  const c = continent.value;
  return c ? loc(c.nameRu, c.nameEn) || c.code : '';
});

useHead({
  title: () => (continentName.value ? `${continentName.value} — ${t('catalog.title')}` : t('catalog.title')),
  meta: [
    {
      name: 'description',
      content: () =>
        continentName.value
          ? `${continentName.value}: ${t('catalog.description')}`
          : t('catalog.description'),
    },
  ],
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <NuxtLinkLocale
      to="/catalog"
      class="text-sm text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
    >
      ← {{ $t('catalog.title') }}
    </NuxtLinkLocale>

    <div
      v-if="error"
      class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <template v-else-if="countries">
      <div class="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
          {{ continentName || code }}
        </h1>
        <span
          v-if="continent"
          class="text-sm text-slate-700 dark:text-slate-300"
        >
          {{ $t('catalog.countriesCount', continent.countriesCount) }}
          ·
          {{ $t('catalog.typesCount', continent.typesCount) }}
        </span>
      </div>

      <p
        v-if="countries.length === 0"
        class="mt-6 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ $t('catalog.continentEmpty') }}
      </p>

      <div
        v-else
        class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <CountryCard
          v-for="country in countries"
          :key="country.slug"
          :country="country"
        />
      </div>
    </template>

    <div
      v-else
      class="mt-8 flex justify-center"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>
  </div>
</template>