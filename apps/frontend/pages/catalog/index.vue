<script setup lang="ts">
import CountryCard from '~/components/CountryCard.vue';
import PlateCard from '~/components/PlateCard.vue';

/**
 * /catalog (задача 11): список стран (GET /catalog/countries со счётчиками)
 * ИЛИ выдача поиска по типам при ?q=*** (GET /catalog/types?q=***
 * с главной). SSR + SEO (useHead title/description).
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
}

interface TypeListResponse {
  items: TypeListItem[];
  total: number;
}

const q = computed(() =>
  typeof route.query.q === 'string' ? route.query.q.trim() : '',
);

const { data: countries, error: countriesError } = await useAsyncData<CountryRow[]>(
  'countries-list',
  () => api.request<CountryRow[]>('/catalog/countries'),
  { default: () => [] },
);

// Поиск кейширован по запросу (ключ включает q) — разный ?q=*** разные записи.
const { data: search } = await useAsyncData<TypeListResponse | null>(
  `type-search-${q.value || 'none'}`,
  async () =>
    q.value
      ? api.request<TypeListResponse>(
          `/catalog/types?q=${encodeURIComponent(q.value)}&limit=100`,
        )
      : null,
  { default: () => null },
);

const localePath = useLocalePath();
const searchInput = ref(q.value);
function submitSearch(): void {
  const value = searchInput.value.trim();
  // localePath — сохранение /en-префикса при внутреннем переходе.
  void navigateTo(localePath(value ? { path: '/catalog', query: { q: value } } : { path: '/catalog' }));
}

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

    <form
      class="mt-4 flex gap-2"
      role="search"
      @submit.prevent="submitSearch"
    >
      <input
        v-model="searchInput"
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

    <!-- Режим поиска: карточки найденных типов. -->
    <template v-if="q">
      <div class="mt-6 flex items-baseline justify-between gap-3">
        <h2 class="text-lg font-semibold text-slate-950 dark:text-white">
          {{ $t('catalog.searchResults') }}
          <span class="ml-1 text-sm font-normal text-slate-500 dark:text-slate-400">
            {{ search?.total ?? 0 }}
          </span>
        </h2>
        <NuxtLinkLocale
          to="/catalog"
          class="text-sm text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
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