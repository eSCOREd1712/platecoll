<script setup lang="ts">
/**
 * Главная страница (решение пользователя 2026-12-27): только список континентов.
 * Поиск/фильтры и список стран — в /catalog.
 */
interface ContinentRow {
  code: string;
  nameRu: string;
  nameEn: string;
  countriesCount: number;
  typesCount: number;
}

const { locale } = useI18n();
const localePath = useLocalePath();
const api = useApi();

const { data: continents, error } = await useAsyncData<ContinentRow[]>(
  'continents-list',
  () => api.request<ContinentRow[]>('/catalog/continents'),
  { default: () => [] },
);

const loc = (ru: string, en: string) => (locale.value === 'ru' ? ru : en);

useHead(() => ({
  title: loc('Platecoll — каталог номерных знаков мира', 'Platecoll — world license plate catalog'),
}));
</script>

<template>
  <div class="mx-auto max-w-[1480px] px-4 py-10">
    <div
      v-if="error"
      class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <!-- Карта континентов + «Прочее» отдельной плиткой (решение пользователя 28.12). -->
    <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_200px]">
      <WorldMap
        :continents="(continents ?? []).filter((c) => c.code !== 'other')"
        @select="(code: string) => navigateTo(localePath(`/catalog/continent/${code}`))"
      />

      <!-- «Прочее»: некаталоговые сущности (непризнанные, сервисные) — вне карты. -->
      <NuxtLinkLocale
        v-for="continent in (continents ?? []).filter((c) => c.code === 'other')"
        :key="continent.code"
        :to="`/catalog/continent/${continent.code}`"
        class="surface-card group flex flex-col justify-between gap-3 p-6 transition hover:border-brand-500/60 hover:shadow-soft"
      >
        <h2 class="text-xl font-semibold uppercase text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
          {{ loc(continent.nameRu, continent.nameEn) || continent.code }}
        </h2>
        <p class="text-sm text-slate-600 dark:text-slate-400">
          {{ $t('home.otherHint') }}
        </p>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700 dark:text-slate-300">
          <span>{{ $t('catalog.countriesCount', continent.countriesCount) }}</span>
          <span>{{ $t('catalog.typesCount', continent.typesCount) }}</span>
        </p>
      </NuxtLinkLocale>
    </div>
  </div>
</template>
