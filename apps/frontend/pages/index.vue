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
const api = useApi();

const { data: continents, error } = await useAsyncData<ContinentRow[]>(
  'continents-list',
  () => api.request<ContinentRow[]>('/catalog/continents'),
  { default: () => [] },
);

const loc = (ru: string, en: string) => (locale.value === 'ru' ? ru : en);

// Поиск по типам с главной (задача 11): q → /catalog?q=...
const searchQuery = ref('');
const submitSearch = () => {
  const q = searchQuery.value.trim();
  navigateTo(q ? `/catalog?q=${encodeURIComponent(q)}` : '/catalog');
};

useHead(() => ({
  title: loc('Platecoll — каталог номерных знаков мира', 'Platecoll — world license plate catalog'),
}));
</script>

<template>
  <div class="mx-auto max-w-5xl px-4 py-10">
    <!-- Поиск по типам (задача 11) — на главной по решению пользователя 2026-12-27 -->
    <form
      class="flex gap-2"
      role="search"
      @submit.prevent="submitSearch"
    >
      <input
        v-model="searchQuery"
        type="search"
        class="input-base"
        :placeholder="$t('home.searchPlaceholder')"
        :aria-label="$t('home.searchPlaceholder')"
      >
      <button
        type="submit"
        class="btn-primary shrink-0"
      >
        {{ $t('home.searchButton') }}
      </button>
    </form>

    <p class="mt-6 text-sm text-slate-700 dark:text-slate-300">
      {{ loc('Выберите континент', 'Choose a continent') }}
    </p>

    <div
      v-if="error"
      class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
