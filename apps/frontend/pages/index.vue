<script setup lang="ts">
import { useBranding } from '~/composables/useBranding';
import CountryCard from '~/components/CountryCard.vue';

/**
 * Главная (задача 11): поиск по типам номеров (q → /catalog?q=), статистика
 * каркаса и «популярные страны» (GET /catalog/countries со счётчиком типов).
 * SSR: все данные приходят с сервера в HTML (useAsyncData + useApi).
 */
const { title } = useBranding();

interface UserCountResponse {
  total: number;
  adminCount: number;
}

interface CountryRow {
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  status: 'current' | 'former' | 'territory';
  typesCount: number;
}

// Статистика каркаса (блок не трогаем — на него опирается e2e basic.spec).
const { data: userCount, error } = await useAsyncData<UserCountResponse>(
  'user-count',
  () => useApi().request<UserCountResponse>('/users/count'),
  { default: () => ({ total: 0, adminCount: 0 }) },
);

const loading = computed(() => userCount.value === null);

// Страны каталога: «популярные» = больше всего типов (даты создания в ответе
// нет, поэтому «последние» не выделяем — сортировка sort из админки задаёт
// общий порядок стран внутри /catalog).
const { data: countries } = await useAsyncData<CountryRow[]>(
  'home-countries',
  () => useApi().request<CountryRow[]>('/catalog/countries'),
  { default: () => [] },
);

const popularCountries = computed(() =>
  [...(countries.value ?? [])]
    .sort((a, b) => b.typesCount - a.typesCount)
    .slice(0, 6),
);

// Поиск по типам: форма уводит на /catalog?q=*** там рендерится выдача GET /catalog/types?q=.
const localePath = useLocalePath();
const searchQuery = ref('');
function submitSearch(): void {
  const q = searchQuery.value.trim();
  if (!q) return;
  // localePath — сохранение /en-префикса при внутреннем переходе.
  void navigateTo(localePath(`/catalog?q=${encodeURIComponent(q)}`));
}
</script>

<template>
  <div class="px-4 py-10 sm:px-6 lg:px-8">
    <div class="mx-auto w-full max-w-3xl">
      <div class="surface-card p-8 text-center">
        <div class="mb-6 inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-soft">
          <svg
            class="h-8 w-8"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"
            />
          </svg>
        </div>

        <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
          {{ title }}
        </h1>
        <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {{ $t('common.intro') }}
        </p>

        <!-- Поиск по типам номеров (задача 11): q → /catalog?q= *** -->
        <form
          class="mt-6 flex gap-2"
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

        <div
          v-if="loading"
          class="mt-8 flex justify-center"
        >
          <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
        </div>

        <div
          v-else-if="error"
          class="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
        >
          {{ $t('common.loadError') }}
        </div>

        <div
          v-else
          class="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          <div class="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center dark:border-slate-800 dark:bg-slate-900/50">
            <p class="text-sm text-slate-500 dark:text-slate-400">
              {{ $t('common.totalUsers') }}
            </p>
            <p class="mt-2 text-5xl font-bold text-slate-950 dark:text-white">
              {{ userCount?.total }}
            </p>
          </div>
          <div class="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center dark:border-slate-800 dark:bg-slate-900/50">
            <p class="text-sm text-slate-500 dark:text-slate-400">
              {{ $t('common.admins') }}
            </p>
            <p class="mt-2 text-5xl font-bold text-brand-600 dark:text-brand-500">
              {{ userCount?.adminCount }}
            </p>
          </div>
        </div>

        <div class="mt-8">
          <NuxtLinkLocale
            to="/catalog"
            class="btn-primary inline-block"
          >
            {{ $t('home.allCountries') }}
          </NuxtLinkLocale>
        </div>
      </div>

      <!-- Популярные страны (типы по убыванию counts; ПУСТО при пустом каталоге). -->
      <section
        v-if="popularCountries.length"
        class="mt-10"
      >
        <h2 class="text-lg font-semibold text-slate-950 dark:text-white">
          {{ $t('home.popularCountries') }}
        </h2>
        <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CountryCard
            v-for="country in popularCountries"
            :key="country.slug"
            :country="country"
          />
        </div>
      </section>
    </div>
  </div>
</template>