<script setup lang="ts">
import { useLocaleName } from '~/composables/useLocaleName';
import { usePeriodTitle } from '~/composables/usePeriodTitle';

/**
 * /catalog/:country (задача 11 + перестройка «Континент → Страна», решение
 * 2026-12-27; иерархия «регионы первичны», решение 2026-12-28): страна +
 * секции «Города и регионы» / «Периоды выпуска» (regions из
 * GET /catalog/countries/:slug). Если у страны есть регионы — секция
 * «Города и регионы» ГЛАВНАЯ (первый блок, крупно), а «Периоды выпуска»
 * СКРЫТА: годы живут внутри региона — плитка региона ведёт на
 * /catalog/:country?region=X, где отдаются только периоды этого региона
 * (GET /catalog/countries/:slug?region=X). Регионов нет — прежнее
 * поведение (секция периодов). SEO: title/description по стране.
 */
const route = useRoute();
const { t } = useI18n();
const loc = useLocaleName();
const periodLabel = usePeriodTitle();

interface PeriodRow {
  id: number;
  fromYear: number | null;
  toYear: number | null;
  titleRu: string | null;
  titleEn: string | null;
}

interface CountryDetail {
  country: {
    slug: string;
    nameRu: string | null;
    nameEn: string | null;
    code: string | null;
    status: 'current' | 'former' | 'territory';
  };
  periods: PeriodRow[];
  /** Города/регионы (plate_type.region группы); пусто — секция не рендерится. */
  regions: Array<{ region: string; typesCount: number }>;
}

const countrySlug = computed(() => String(route.params.country ?? ''));

/** Активный регион из URL (?region=X) — периоды этого региона под ним. */
const regionParam = computed(() =>
  typeof route.query.region === 'string' ? String(route.query.region).trim() : '',
);

const { data, error } = await useAsyncData<CountryDetail | null>(
  `country-${countrySlug.value}-${regionParam.value}`,
  () => {
    const qs = regionParam.value ? `?region=${encodeURIComponent(regionParam.value)}` : '';
    return useApi().request<CountryDetail>(`/catalog/countries/${countrySlug.value}${qs}`);
  },
  { default: () => null },
);

const hasRegions = computed(() => Boolean(data.value?.regions?.length));
/** Периоды показываем при regionParam только когда регионы реально есть. */
const showRegionPeriods = computed(() => hasRegions.value && regionParam.value !== '');

const countryName = computed(() => {
  const d = data.value?.country;
  return d ? loc(d.nameRu, d.nameEn) || d.slug : '';
});

/** «1900–1950» / «с 1900» / «до 1950» / '' — как есть из nullable годов. */
function yearRange(p: PeriodRow): string {
  if (p.fromYear != null && p.toYear != null) return `${p.fromYear}–${p.toYear}`;
  if (p.fromYear != null) return `${p.fromYear}–…`;
  if (p.toYear != null) return `…–${p.toYear}`;
  return '';
}

useHead({
  title: () => (countryName.value ? `${countryName.value} — ${t('catalog.title')}` : t('catalog.title')),
  meta: [
    {
      name: 'description',
      content: () =>
        countryName.value
          ? `${countryName.value}: ${t('catalog.periodsTitle')}. ${t('catalog.description')}`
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

    <template v-else-if="data">
      <div class="mt-3 flex flex-wrap items-center gap-3">
        <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
          {{ countryName }}
        </h1>
        <span
          v-if="data.country.code"
          class="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
        >
          {{ data.country.code }}
        </span>
        <span
          v-if="data.country.status !== 'current'"
          class="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400"
        >
          {{ $t(data.country.status === 'former' ? 'catalog.statusFormer' : 'catalog.statusTerritory') }}
        </span>
      </div>

      <!-- «Города и регионы» — ГЛАВНАЯ секция, если у страны есть регионы
           (иерархия «регионы первичны», решение 2026-12-28): первый блок,
           крупно; годы живут внутри региона (?region=X). -->
      <template v-if="hasRegions">
        <h2 class="mt-8 text-xl font-semibold text-slate-950 dark:text-white">
          {{ $t('catalog.regionsTitle') }}
        </h2>

        <div
          class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <NuxtLinkLocale
            v-for="region in data.regions"
            :key="region.region"
            :to="`/catalog/${countrySlug}?region=${encodeURIComponent(region.region)}`"
            class="surface-card group flex items-center justify-between gap-3 p-6 transition hover:border-brand-500/60 hover:shadow-soft"
            :class="region.region === regionParam ? 'border-brand-500/60' : ''"
          >
            <span class="truncate text-lg font-semibold uppercase text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
              {{ region.region }}
            </span>
            <span
              class="inline-flex shrink-0 items-center rounded-full bg-brand-50 px-3 py-1.5 dark:bg-brand-600/10"
              :aria-label="$t('catalog.regionsTypesAria')"
            >
              <span class="text-base font-bold text-brand-600 dark:text-brand-400">
                {{ region.typesCount }}
              </span>
            </span>
          </NuxtLinkLocale>
        </div>
      </template>

      <!-- «Периоды выпуска»: СКРЫТА, пока у страны есть регионы и не выбран
           регион (годы внутри региона); при ?region=X — периоды этого
           региона; регионов нет — прежнее поведение. -->
      <template v-if="!hasRegions || showRegionPeriods">
        <template v-if="showRegionPeriods">
          <NuxtLinkLocale
            :to="`/catalog/${countrySlug}`"
            class="mt-6 inline-block text-sm text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
          >
            ← {{ $t('catalog.allRegions') }}
          </NuxtLinkLocale>
          <h2 class="mt-4 text-lg font-semibold text-slate-950 dark:text-white">
            {{ $t('catalog.periodsTitle') }} — {{ regionParam }}
          </h2>
        </template>
        <h2
          v-else
          class="mt-8 text-lg font-semibold text-slate-950 dark:text-white"
        >
          {{ $t('catalog.periodsTitle') }}
        </h2>

        <p
          v-if="data.periods.length === 0"
          class="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
        >
          {{ $t('catalog.noPeriods') }}
        </p>

        <div
          v-else
          class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
        >
          <NuxtLinkLocale
            v-for="period in data.periods"
            :key="period.id"
            :to="`/catalog/${countrySlug}/${period.id}`"
            class="surface-card group flex flex-col gap-2 p-5 transition hover:border-brand-500/60 hover:shadow-soft"
          >
            <span class="text-base font-semibold text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
              {{ periodLabel(period) || yearRange(period) || $t('catalog.noDates') }}
            </span>
            <span
              v-if="yearRange(period)"
              class="text-sm text-slate-700 dark:text-slate-300"
            >
              {{ yearRange(period) }}
            </span>
          </NuxtLinkLocale>
        </div>
      </template>
    </template>

    <div
      v-else
      class="mt-8 flex justify-center"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>
  </div>
</template>