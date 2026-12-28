<script setup lang="ts">
/**
 * CatalogTree — левый сайдбар каталога: иерархия «Континент → Страна → Регион».
 * Положение пользователя определяется по маршруту (/catalog/continent/:code,
 * /catalog/:country, ?region=X) и подсвечивается; каждый уровень кликабелен —
 * можно вернуться на любой уровень выше. Раскрыт только активный путь.
 *
 * Данные: GET /catalog/continents (кеш 'continents-list' — общий с /catalog),
 * GET /catalog/countries?continent=CODE&sort=LOCALE (кеш общий со страницей
 * континента), GET /catalog/countries/:slug (без ?region — полный список
 * регионов страны; country.continent приходит из энтити).
 */
import { titleCase } from '~/utils/titleCase';

const route = useRoute();
const { locale } = useI18n();
const api = useApi();
const loc = useLocaleName();

interface ContinentRow { code: string; nameRu: string; nameEn: string; countriesCount: number; typesCount: number }
interface CountryRow { slug: string; nameRu: string | null; nameEn: string | null; code: string | null; status: 'current' | 'former' | 'territory'; typesCount: number }
interface CountryDetail { country: { slug: string; nameRu: string | null; nameEn: string | null; continent: string | null }; regions: Array<{ region: string; typesCount: number }> }

const activeContinent = computed(() => String(route.params.code ?? ''));
const activeRegionQuery = computed(() => (typeof route.query.region === 'string' ? route.query.region : ''));

// На странице типа (/plates/:slug) маршрут не знает страны/региона — узнаём их
// из агрегата типа (GET /catalog/types/:slug отдаёт country и type.region).
interface PlateViewMini { type: { region: string | null }; country: { slug: string } }
const plateSlug = computed(() => (route.path.startsWith('/plates/') ? String(route.params.slug ?? '') : ''));
/** Пустой агрегат — чтобы useAsyncData всегда возвращал значение (не null). */
const EMPTY_PLATE: PlateViewMini = { type: { region: null }, country: { slug: '' } };
const { data: plateView } = await useAsyncData<PlateViewMini>(
  computed(() => (plateSlug.value ? `plates-tree-${plateSlug.value}` : 'plates-tree-none')),
  () => (plateSlug.value ? api.request<PlateViewMini>(`/catalog/types/${plateSlug.value}`) : Promise.resolve(EMPTY_PLATE)),
  { default: () => EMPTY_PLATE },
);

const activeCountry = computed(() => String(route.params.country ?? plateView.value?.country?.slug ?? ''));
const activeRegion = computed(() => activeRegionQuery.value || plateView.value?.type?.region || '');

// На странице страны континент узнаём из её detail (поле continent энтити).
const EMPTY_DETAIL: CountryDetail = {
  country: { slug: '', nameRu: null, nameEn: null, continent: null },
  regions: [],
};
const { data: countryDetail } = await useAsyncData<CountryDetail>(
  computed(() => (activeCountry.value ? `country-regions-${activeCountry.value}` : 'country-regions-none')),
  () => (activeCountry.value ? api.request<CountryDetail>(`/catalog/countries/${activeCountry.value}`) : Promise.resolve(EMPTY_DETAIL)),
  { default: () => EMPTY_DETAIL },
);

const currentContinent = computed(() => activeContinent.value || countryDetail.value?.country?.continent || '');

const { data: continents } = await useAsyncData<ContinentRow[]>(
  'continents-list',
  () => api.request<ContinentRow[]>('/catalog/continents'),
  { default: () => [] },
);

// Ключ и опции ДОЛЖНЫ совпадать со страницей континента (общий кеш) — иначе
// Nuxt ругается на «Incompatible options» и дублирует запрос.
const countriesKey = computed(() => (currentContinent.value ? `continent-countries-${currentContinent.value}-${locale.value}` : 'continent-countries-none'));
const { data: countries } = await useAsyncData<CountryRow[] | null>(
  countriesKey,
  () =>
    currentContinent.value
      ? api.request<CountryRow[]>(`/catalog/countries?continent=${encodeURIComponent(currentContinent.value)}&sort=${locale.value}`)
      : Promise.resolve(null),
  { default: () => null },
);

const itemClass = (active: boolean) =>
  [
    'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm transition',
    active
      ? 'bg-brand-600 font-semibold text-white'
      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
  ].join(' ');
</script>

<template>
  <nav aria-label="Catalog hierarchy">
    <p class="px-2.5 pb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
      {{ $t('catalog.treeTitle') }}
    </p>

    <!-- Уровень 1: континенты. -->
    <ul class="space-y-0.5">
      <li
        v-for="c in continents"
        :key="c.code"
      >
        <NuxtLinkLocale
          :to="`/catalog/continent/${c.code}`"
          :class="itemClass(c.code === currentContinent)"
          :aria-current="c.code === currentContinent ? 'true' : undefined"
        >
          <span class="truncate">{{ loc(c.nameRu, c.nameEn) || c.code }}</span>
          <span class="shrink-0 text-xs opacity-70">{{ c.countriesCount }}</span>
        </NuxtLinkLocale>

        <!-- Уровень 2: страны активного континента. -->
        <ul
          v-if="c.code === currentContinent && countries && countries.length"
          class="ml-3 mt-0.5 space-y-0.5 border-l border-slate-200 pl-2 dark:border-slate-700"
        >
          <li
            v-for="country in countries"
            :key="country.slug"
          >
            <NuxtLinkLocale
              :to="`/catalog/${country.slug}`"
              :class="itemClass(country.slug === activeCountry)"
              :aria-current="country.slug === activeCountry ? 'true' : undefined"
            >
              <!-- Title Case вместо сырого регистра БД (см. utils/titleCase). -->
              <span class="truncate">{{ titleCase(loc(country.nameRu, country.nameEn) || country.slug) }}</span>
              <span class="shrink-0 text-xs opacity-70">{{ country.typesCount }}</span>
            </NuxtLinkLocale>

            <!-- Уровень 3: регионы/города активной страны. -->
            <ul
              v-if="country.slug === activeCountry && countryDetail.regions.length"
              class="ml-3 mt-0.5 space-y-0.5 border-l border-slate-200 pl-2 dark:border-slate-700"
            >
              <li>
                <NuxtLinkLocale
                  :to="`/catalog/${country.slug}`"
                  :class="itemClass(!activeRegion)"
                >
                  <span class="truncate">{{ $t('catalog.allRegions') }}</span>
                </NuxtLinkLocale>
              </li>
              <li
                v-for="r in countryDetail.regions"
                :key="r.region"
              >
                <NuxtLinkLocale
                  :to="`/catalog/${country.slug}?region=${encodeURIComponent(r.region)}`"
                  :class="itemClass(r.region === activeRegion)"
                  :aria-current="r.region === activeRegion ? 'true' : undefined"
                >
                  <span class="truncate">{{ titleCase(r.region) }}</span>
                  <span class="shrink-0 text-xs opacity-70">{{ r.typesCount }}</span>
                </NuxtLinkLocale>
              </li>
            </ul>
          </li>
        </ul>
      </li>
    </ul>
  </nav>
</template>
