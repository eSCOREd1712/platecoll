<script setup lang="ts">
/**
 * CatalogSearch — правый сайдбар каталога: окна поиска.
 * 1) Поиск по типам номеров: q → /catalog?q=… (тот же механизм, что с главной).
 * 2) Переход к стране: клиентский фильтр по всем странам каталога
 *    (GET /catalog/countries?sort=LOCALE — весь список, ~сотни строк) → клик
 *    ведёт на страницу страны. Пустой ввод = подсказка, ничего не найдено —
 *    подпись catalog.noMatches.
 */
const { locale } = useI18n();
const api = useApi();
const loc = useLocaleName();
const localePath = useLocalePath();

interface CountryRow { slug: string; nameRu: string | null; nameEn: string | null; code: string | null; typesCount: number }

const query = ref('');
const submitSearch = () => {
  const q = query.value.trim();
  navigateTo(localePath(q ? `/catalog?q=${encodeURIComponent(q)}` : '/catalog'));
};

const jump = ref('');
const { data: allCountries } = await useAsyncData<CountryRow[]>(
  computed(() => `all-countries-${locale.value}`),
  () => api.request<CountryRow[]>(`/catalog/countries?sort=${locale.value}`),
  { default: () => [] },
);

const matches = computed(() => {
  const q = jump.value.trim().toLowerCase();
  if (!q) return [];
  return allCountries.value
    .filter((c) => {
      const ru = (c.nameRu || '').toLowerCase();
      const en = (c.nameEn || '').toLowerCase();
      return ru.includes(q) || en.includes(q) || (c.code || '').toLowerCase().startsWith(q) || c.slug.includes(q);
    })
    .slice(0, 8);
});

const go = (slug: string) => {
  jump.value = '';
  navigateTo(localePath(`/catalog/${slug}`));
};
</script>

<template>
  <div class="space-y-4">
    <!-- Окно 1: поиск по типам номеров. -->
    <section
      class="surface-card p-4"
      aria-label="Catalog search"
    >
      <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {{ $t('catalog.searchTitle') }}
      </p>
      <form
        role="search"
        @submit.prevent="submitSearch"
      >
        <input
          id="catalog-types-search"
          v-model="query"
          type="search"
          autocomplete="off"
          name="q"
          class="input-base"
          :placeholder="$t('catalog.searchPlaceholder')"
          :aria-label="$t('catalog.searchPlaceholder')"
        >
        <button
          type="submit"
          class="btn-primary mt-2 w-full"
        >
          {{ $t('catalog.searchBtn') }}
        </button>
      </form>
    </section>

    <!-- Окно 2: быстрый переход к стране. -->
    <section
      class="surface-card p-4"
      aria-label="Jump to country"
    >
      <p class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {{ $t('catalog.jumpTitle') }}
      </p>
      <input
        id="catalog-country-jump"
        v-model="jump"
        type="search"
        autocomplete="off"
        name="country"
        class="input-base"
        :placeholder="$t('catalog.jumpPlaceholder')"
        :aria-label="$t('catalog.jumpPlaceholder')"
      >
      <ul
        v-if="jump.trim()"
        class="mt-2 max-h-64 space-y-0.5 overflow-y-auto"
      >
        <li
          v-if="matches.length === 0"
          class="px-2 py-1.5 text-sm text-slate-700 dark:text-slate-300"
        >
          {{ $t('catalog.noMatches') }}
        </li>
        <li
          v-for="c in matches"
          v-else
          :key="c.slug"
        >
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-slate-700 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="go(c.slug)"
          >
            <span class="truncate">{{ loc(c.nameRu, c.nameEn) || c.slug }}</span>
            <span class="shrink-0 text-xs opacity-70">{{ c.typesCount }}</span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>
