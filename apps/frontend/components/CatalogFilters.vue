<script setup lang="ts">
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * CatalogFilters — панель UI-фильтров GET /catalog/types (задача 15, гибрид
 * каркас+референсы): q-поиск, категория (публичный GET /catalog/categories),
 * редкость min/max, регион, форма (значения TypeFilterQueryDto:
 * rect/square/other). Состояние живёт в URL-query — SSR-дружественно,
 * ссылочно и переживает смену локали; пустые поля из query исключаются.
 * Примечание: страна/период — контекст страницы (route params), в query не
 * дублируются: страница сама добавляет их к запросу типов.
 */
interface CategoryOption {
  slug: string;
  nameRu: string;
  nameEn: string;
}

// Категории: публичный список, ключ кеширования стабилен (не зависит от query).
const { data: categories } = await useAsyncData<CategoryOption[]>(
  'catalog-filter-categories',
  () => useApi().request<CategoryOption[]>('/catalog/categories'),
  { default: () => [] },
);

const route = useRoute();
const loc = useLocaleName();

const strParam = (key: string): string =>
  typeof route.query[key] === 'string' ? String(route.query[key]) : '';

const q = ref(strParam('q'));
const category = ref(strParam('category'));
const rarityMin = ref(strParam('rarityMin'));
const rarityMax = ref(strParam('rarityMax'));
const region = ref(strParam('region'));
const form = ref(strParam('form'));

// Ресинхронизация с URL: возврат на чистый /catalog, переход по ссылки «назад»
// или смена локали — панель не должна держать устаревшие значения.
watch(
  () => route.fullPath,
  () => {
    q.value = strParam('q');
    category.value = strParam('category');
    rarityMin.value = strParam('rarityMin');
    rarityMax.value = strParam('rarityMax');
    region.value = strParam('region');
    form.value = strParam('form');
  },
);

const hasFilters = computed(() =>
  Boolean(q.value || category.value || rarityMin.value || rarityMax.value || region.value || form.value),
);

/** Все непустые поля → query того же пути (locale-префикс сохраняется в path). */
function apply(): void {
  const query: Record<string, string> = {};
  const put = (key: string, value: string): void => {
    if (value.trim()) query[key] = value.trim();
  };
  put('q', q.value);
  put('category', category.value);
  put('rarityMin', rarityMin.value);
  put('rarityMax', rarityMax.value);
  put('region', region.value);
  put('form', form.value);
  void navigateTo({ path: route.path, query });
}

function reset(): void {
  void navigateTo({ path: route.path });
}
</script>

<template>
  <form
    class="surface-card mt-4 p-4 sm:p-5"
    @submit.prevent="apply"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-slate-950 dark:text-white">
        {{ $t('catalog.filtersTitle') }}
      </h2>
      <button
        v-if="hasFilters"
        type="button"
        class="text-sm text-brand-600 transition hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
        @click="reset"
      >
        {{ $t('catalog.resetFilters') }}
      </button>
    </div>

    <div class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <!-- q-поиск: широкая ячейка (placeholder как на главной). -->
      <div class="sm:col-span-2 lg:col-span-3">
        <label
          for="flt-q"
          class="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {{ $t('home.searchPlaceholder') }}
        </label>
        <input
          id="flt-q"
          v-model="q"
          type="search"
          class="input-compact"
          :placeholder="$t('home.searchPlaceholder')"
          maxlength="100"
        >
      </div>

      <div>
        <label
          for="flt-category"
          class="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {{ $t('catalog.filterCategory') }}
        </label>
        <select
          id="flt-category"
          v-model="category"
          class="input-compact"
        >
          <option value="">
            {{ $t('catalog.filterAny') }}
          </option>
          <option
            v-for="c in categories ?? []"
            :key="c.slug"
            :value="c.slug"
          >
            {{ loc(c.nameRu, c.nameEn) }}
          </option>
        </select>
      </div>

      <div>
        <label
          for="flt-region"
          class="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {{ $t('catalog.filterRegion') }}
        </label>
        <input
          id="flt-region"
          v-model="region"
          type="text"
          class="input-compact"
          maxlength="100"
        >
      </div>

      <div>
        <label
          for="flt-form"
          class="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400"
        >
          {{ $t('catalog.filterForm') }}
        </label>
        <select
          id="flt-form"
          v-model="form"
          class="input-compact"
        >
          <option value="">
            {{ $t('catalog.filterAny') }}
          </option>
          <option value="rect">
            {{ $t('forms.rect') }}
          </option>
          <option value="square">
            {{ $t('forms.square') }}
          </option>
          <option value="other">
            {{ $t('forms.other') }}
          </option>
        </select>
      </div>

      <!-- Редкость: диапазон 0–10 (Min/Max DTO); native min/max не даст отправить мусор. -->
      <div>
        <span class="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">
          {{ $t('catalog.filterRarity') }}
        </span>
        <div class="flex items-center gap-2">
          <input
            v-model="rarityMin"
            type="number"
            min="0"
            max="10"
            step="1"
            inputmode="numeric"
            class="input-compact"
            :aria-label="$t('catalog.filterRarityFrom')"
          >
          <span
            class="shrink-0 text-slate-400 dark:text-slate-500"
            aria-hidden="true"
          >—</span>
          <input
            v-model="rarityMax"
            type="number"
            min="0"
            max="10"
            step="1"
            inputmode="numeric"
            class="input-compact"
            :aria-label="$t('catalog.filterRarityTo')"
          >
        </div>
      </div>

      <div class="flex items-end">
        <button
          type="submit"
          class="btn-primary w-full sm:w-auto"
        >
          {{ $t('catalog.applyFilters') }}
        </button>
      </div>
    </div>
  </form>
</template>