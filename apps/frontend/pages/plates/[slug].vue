<script setup lang="ts">
import ShowcaseTabs from '~/components/ShowcaseTabs.vue';
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * /plates/:slug — витрина типа номера (задача 11, ТЗ §3.1-2): эталон-фото,
 * характеристики, редкость, разделы owners/want/sale, действия → на вход.
 * Данные: GET /catalog/types/:slug (агрегат витрины считается бэкендом).
 * Эталон: публичный GET /api/catalog/types/:slug/reference — без JWT, гость
 * видит фото; файл резолвится бэкендом из reference_file_id (фикс задачи 11;
 * раньше был files/stream под JwtAuthGuard → 401 у гостя).
 */
const route = useRoute();
const { t } = useI18n();
const loc = useLocaleName();
const config = useRuntimeConfig();

interface PlateView {
  type: {
    id: number;
    slug: string;
    periodId: number;
    form: string | null;
    region: string | null;
    rarity: number | null;
    attrsJsonb: unknown;
    sourceRef: string | null;
  };
  category: { slug: string; nameRu: string; nameEn: string };
  period: { fromYear: number | null; toYear: number | null; titleRu: string | null; titleEn: string | null };
  country: { slug: string; nameRu: string | null; nameEn: string | null };
  referenceFile: { id: number; fileKey: string } | null;
  showcase: {
    ownersCount: number;
    owners: Array<{ userId: number; login: string | null }>;
    want: Array<{ userId: number; login: string | null }>;
    sale: Array<{ instanceId: number; userId: number; login: string | null; priceRub: number | null }>;
  };
}

const slug = computed(() => String(route.params.slug ?? ''));

const { data, error } = await useAsyncData<PlateView | null>(
  `plate-${slug.value}`,
  () => useApi().request<PlateView>(`/catalog/types/${encodeURIComponent(slug.value)}`),
  { default: () => null },
);

const plateTitle = computed(() => {
  const ty = data.value?.type;
  return ty ? ty.region || ty.slug : '';
});
const categoryName = computed(() => {
  const c = data.value?.category;
  return c ? loc(c.nameRu, c.nameEn) : '';
});
const countryName = computed(() => {
  const c = data.value?.country;
  return c ? loc(c.nameRu, c.nameEn) || c.slug : '';
});
const periodLabel = computed(() => {
  const p = data.value?.period;
  if (!p) return '';
  const title = loc(p.titleRu, p.titleEn);
  if (title) return title;
  if (p.fromYear != null && p.toYear != null) return `${p.fromYear}–${p.toYear}`;
  if (p.fromYear != null) return `${p.fromYear}–…`;
  if (p.toYear != null) return `…–${p.toYear}`;
  return '';
});

/** URL эталон-фото: публичный эндпоинт каталога (виден гостю без JWT). */
const referenceUrl = computed(() => {
  const f = data.value?.referenceFile;
  if (!f) return null;
  return `${config.public.apiBase}/catalog/types/${encodeURIComponent(slug.value)}/reference`;
});

/** attrsJsonb → плоский список пар для отображения (значение скаляр/массив/JSON). */
const attrs = computed<Array<{ key: string; value: string }>>(() => {
  let raw = data.value?.type.attrsJsonb;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).map(([key, value]) => ({
    key,
    value: formatAttrValue(value),
  }));
});

function formatAttrValue(value: unknown): string {
  if (value == null) return '—';
  if (Array.isArray(value)) return value.map(formatAttrValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

useHead({
  title: () =>
    [plateTitle.value, categoryName.value, countryName.value].filter(Boolean).join(' · '),
  meta: [
    {
      name: 'description',
      content: () =>
        plateTitle.value
          ? `${[countryName.value, categoryName.value, periodLabel.value].filter(Boolean).join(', ')}. ${t('catalog.description')}`
          : t('catalog.description'),
    },
  ],
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <div
      v-if="error"
      class="rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <div
      v-else-if="!data"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <article
      v-else
      class="grid gap-8 lg:grid-cols-2"
    >
      <!-- Эталон-фото (или заглушка, если не загружено). -->
      <div>
        <img
          v-if="referenceUrl"
          :src="referenceUrl"
          :alt="plateTitle"
          loading="lazy"
          class="w-full rounded-2xl border border-slate-200 bg-white object-contain shadow-soft dark:border-slate-800"
        >
        <div
          v-else
          class="surface-muted flex min-h-48 items-center justify-center p-8 text-center text-sm text-slate-500 dark:text-slate-400"
        >
          {{ $t('plates.noReference') }}
        </div>
        <p
          v-if="referenceUrl"
          class="mt-2 text-xs text-slate-400 dark:text-slate-500"
        >
          {{ $t('plates.reference') }}
        </p>
      </div>

      <!-- Характеристики + действия. -->
      <div>
        <nav class="flex flex-wrap gap-2 text-sm text-slate-500 dark:text-slate-400">
          <NuxtLinkLocale
            :to="`/catalog/${data.country.slug}`"
            class="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
          >
            {{ countryName }}
          </NuxtLinkLocale>
          <span>/</span>
          <NuxtLinkLocale
            :to="`/catalog/${data.country.slug}/${data.type.periodId}`"
            class="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
          >
            {{ periodLabel || `#${data.type.periodId}` }}
          </NuxtLinkLocale>
        </nav>

        <h1 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
          {{ plateTitle }}
        </h1>
        <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {{ categoryName }}
        </p>

        <dl class="mt-6 space-y-3 text-sm">
          <div class="flex gap-3">
            <dt class="w-32 shrink-0 text-slate-500 dark:text-slate-400">
              {{ $t('plates.rarity') }}
            </dt>
            <dd>
              <span
                class="rounded-lg px-2 py-1 text-xs font-medium"
                :class="
                  data.type.rarity == null
                    ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                    : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                "
              >
                {{ data.type.rarity ?? $t('rarity.notRated') }}
              </span>
            </dd>
          </div>
          <div
            v-if="data.type.region"
            class="flex gap-3"
          >
            <dt class="w-32 shrink-0 text-slate-500 dark:text-slate-400">
              {{ $t('plates.region') }}
            </dt>
            <dd class="text-slate-900 dark:text-slate-100">
              {{ data.type.region }}
            </dd>
          </div>
          <div
            v-if="data.type.form"
            class="flex gap-3"
          >
            <dt class="w-32 shrink-0 text-slate-500 dark:text-slate-400">
              {{ $t('plates.form') }}
            </dt>
            <dd class="text-slate-900 dark:text-slate-100">
              {{ $t(`forms.${data.type.form}`) }}
            </dd>
          </div>
          <div
            v-for="attr in attrs"
            :key="attr.key"
            class="flex gap-3"
          >
            <dt class="w-32 shrink-0 break-all text-slate-500 dark:text-slate-400">
              {{ attr.key }}
            </dt>
            <dd class="min-w-0 break-words text-slate-900 dark:text-slate-100">
              {{ attr.value }}
            </dd>
          </div>
          <div
            v-if="data.type.sourceRef"
            class="flex gap-3"
          >
            <dt class="w-32 shrink-0 text-slate-500 dark:text-slate-400">
              {{ $t('plates.source') }}
            </dt>
            <dd class="min-w-0">
              <a
                v-if="data.type.sourceRef.startsWith('http')"
                :href="data.type.sourceRef"
                target="_blank"
                rel="noopener noreferrer"
                class="break-all text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
              >
                {{ data.type.sourceRef }}
              </a>
              <span
                v-else
                class="break-all text-slate-900 dark:text-slate-100"
              >
                {{ data.type.sourceRef }}
              </span>
            </dd>
          </div>
        </dl>

        <!--
          Действия (AC задачи 11 «действия → на вход»): полноценное добавление
          экземпляров — задача 12 (ЛК /me), поэтому до её реализации все четыре
          кнопки ведут на /login (залогиненный гость middleware/guest уйдёт в /admin).
        -->
        <div class="mt-8">
          <p class="mb-3 text-sm text-slate-500 dark:text-slate-400">
            {{ $t('plates.actionsHint') }}
          </p>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <NuxtLinkLocale
              to="/login"
              class="btn-primary"
            >
              {{ $t('actions.addToCollection') }}
            </NuxtLinkLocale>
            <NuxtLinkLocale
              to="/login"
              class="btn-secondary"
            >
              {{ $t('actions.wantBuy') }}
            </NuxtLinkLocale>
            <NuxtLinkLocale
              to="/login"
              class="btn-secondary"
            >
              {{ $t('actions.exchange') }}
            </NuxtLinkLocale>
            <NuxtLinkLocale
              to="/login"
              class="btn-secondary"
            >
              {{ $t('actions.sell') }}
            </NuxtLinkLocale>
          </div>
        </div>
      </div>
    </article>

    <!-- Витрина: у кого есть / хотят / продают. -->
    <section
      v-if="data"
      class="mt-10"
    >
      <ShowcaseTabs :showcase="data.showcase" />
    </section>
  </div>
</template>