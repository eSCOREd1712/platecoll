<script setup lang="ts">
import PlateCard from '~/components/PlateCard.vue';
import CatalogFilters from '~/components/CatalogFilters.vue';
import { useLocaleName } from '~/composables/useLocaleName';
import { usePeriodTitle } from '~/composables/usePeriodTitle';

/**
 * /catalog/:country/:period (задача 11+15): страница периода — SSR + SEO.
 * Данные: GET /catalog/periods/:id (период + его типы) и GET
 * /catalog/countries/:slug (имя страны для заголовка/навязки). Фильтр types
 * по period принимает только числовой id (slug фильтром не поддерживается),
 * поэтому :period в маршруте — id периода. При активных фильтрах (задача 15)
 * типы берутся из GET /catalog/types?period=…+фильтры (все фильтры поддержаны API).
 */
const route = useRoute();
const { t } = useI18n();
const loc = useLocaleName();
const periodLabel = usePeriodTitle();

interface PeriodRow {
  id: number;
  countryId: number;
  fromYear: number | null;
  toYear: number | null;
  titleRu: string | null;
  titleEn: string | null;
}

interface TypeListItem {
  slug: string;
  region: string | null;
  rarity: number | null;
  category: { slug: string; nameRu: string; nameEn: string };
  country?: { slug: string; nameRu: string | null; nameEn: string | null } | null;
  period?: { titleRu: string | null; titleEn: string | null; fromYear: number | null; toYear: number | null } | null;
}

interface PeriodPageData {
  country: { slug: string; nameRu: string | null; nameEn: string | null };
  period: PeriodRow;
  types: TypeListItem[];
}

const countrySlug = computed(() => String(route.params.country ?? ''));
const periodId = computed(() => String(route.params.period ?? ''));

// Фильтры панели (задача 15): при любом активном типы периода берутся
// через GET /catalog/types с period+фильтрами вместо нефильтрованного periods/:id.types.
const FILTER_KEYS = ['q', 'category', 'rarityMin', 'rarityMax', 'region', 'form'] as const;
const strParam = (key: string): string =>
  typeof route.query[key] === 'string' ? String(route.query[key]).trim() : '';
const filters = computed<Record<string, string>>(() =>
  Object.fromEntries(FILTER_KEYS.map((k) => [k, strParam(k)])),
);
const hasFilters = computed(() => FILTER_KEYS.some((k) => filters.value[k]));

const { data, error } = await useAsyncData<PeriodPageData | null>(
  `period-page-${countrySlug.value}-${periodId.value}-${JSON.stringify(filters.value)}`,
  async () => {
    const api = useApi();
    const [countryRes, periodRes] = await Promise.all([
      // GET /catalog/countries/:slug отдаёт {country, periods} — берём country.
      api.request<{ country: { slug: string; nameRu: string | null; nameEn: string | null }; periods: unknown[] }>(
        `/catalog/countries/${encodeURIComponent(countrySlug.value)}`,
      ),
      api.request<{ period: PeriodRow; types: TypeListItem[] }>(
        `/catalog/periods/${encodeURIComponent(periodId.value)}`,
      ),
    ]);
    let types = periodRes.types;
    if (hasFilters.value) {
      const qs = new URLSearchParams();
      qs.set('period', periodId.value);
      for (const key of FILTER_KEYS) {
        const value = filters.value[key];
        if (value) qs.set(key, value);
      }
      qs.set('limit', '100');
      types = (await api.request<{ items: TypeListItem[] }>(`/catalog/types?${qs.toString()}`)).items;
    }
    return { country: countryRes.country, period: periodRes.period, types };
  },
  { default: () => null },
);

function yearRange(p: PeriodRow): string {
  if (p.fromYear != null && p.toYear != null) return `${p.fromYear}–${p.toYear}`;
  if (p.fromYear != null) return `${p.fromYear}–…`;
  if (p.toYear != null) return `…–${p.toYear}`;
  return '';
}

const countryName = computed(() => {
  const c = data.value?.country;
  return c ? loc(c.nameRu, c.nameEn) || c.slug : '';
});
const periodTitle = computed(() => {
  const p = data.value?.period;
  return p ? periodLabel(p) || yearRange(p) : '';
});

useHead({
  title: () =>
    periodTitle.value && countryName.value
      ? `${periodTitle.value} — ${countryName.value}`
      : t('catalog.title'),
  meta: [
    {
      name: 'description',
      content: () =>
        periodTitle.value && countryName.value
          ? `${countryName.value}, ${periodTitle.value}: ${t('catalog.description')}`
          : t('catalog.description'),
    },
  ],
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <NuxtLinkLocale
      :to="`/catalog/${countrySlug}`"
      class="text-sm text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
    >
      ← {{ countryName || $t('catalog.title') }}
    </NuxtLinkLocale>

    <div
      v-if="error"
      class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <template v-else-if="data">
      <h1 class="mt-3 text-2xl font-semibold text-slate-950 dark:text-white">
        {{ periodTitle || $t('catalog.noDates') }}
      </h1>
      <p
        v-if="yearRange(data.period)"
        class="mt-1 text-sm text-slate-700 dark:text-slate-300"
      >
        {{ yearRange(data.period) }}
      </p>

      <!-- Панель фильтров периода (задача 15): q/категория/редкость/регион/форма. -->
      <CatalogFilters />

      <p
        v-if="data.types.length === 0"
        class="mt-6 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ hasFilters ? $t('catalog.searchEmpty') : $t('common.empty') }}
      </p>

      <div
        v-else
        class="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
      >
        <PlateCard
          v-for="item in data.types"
          :key="item.slug"
          :item="item"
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