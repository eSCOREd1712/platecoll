<script setup lang="ts">
import ShowcaseTabs from '~/components/ShowcaseTabs.vue';
import { useLocaleName } from '~/composables/useLocaleName';
import { usePeriodTitle } from '~/composables/usePeriodTitle';

/**
 * /plates/:slug — витрина типа номера (задача 11, ТЗ §3.1-2): эталон-фото,
 * характеристики, редкость, разделы owners/want/sale, действия → на вход.
 * Данные: GET /catalog/types/:slug (агрегат витрины считается бэкендом).
 * Эталон: публичный GET /api/catalog/types/:slug/reference — без JWT, гость
 * видит фото; файл резолвится бэкендом из reference_file_id (фикс задачи 11;
 * раньше был files/stream под JwtAuthGuard → 401 у гостя).
 */
const route = useRoute();
const actionState = ref<{ busy: boolean; done: string | null; error: string | null }>({
  busy: false,
  done: null,
  error: null,
});
const showPhotoFlow = ref(false);
const { t, locale } = useI18n();
const { isAuthenticated, user } = useAuth();
const api = useApi();

// Действия витрины для залогиненного (решение пользователя 2026-12-28):
// «Хочу» — мгновенно без фото; остальные — форма в ЛК с выбранным типом.
const addTypePath = computed(() => `/me/collection?add=${encodeURIComponent(data.value?.type?.slug ?? '')}`);
// Аудит UX 28.12: авторизация спрашивается только при попытке взаимодействия
// (клик по действию витрины) — после входа возвращаем на эту же страницу.
const requireAuth = () => {
  navigateTo(`/login?redirect=${encodeURIComponent(route.fullPath)}`);
};
async function quickWant() {
  if (!data.value || actionState.value.busy) return;
  actionState.value = { busy: true, done: null, error: null };
  try {
    await api.request('/collections/instances', {
      method: 'POST',
      body: { plateTypeId: data.value.type.id, number: `W${Date.now() % 100000}`, status: 'want' },
    });
    actionState.value = { busy: false, done: 'want', error: null };
  } catch {
    actionState.value = { busy: false, done: null, error: 'fail' };
  }
}
const loc = useLocaleName();
const realPeriodTitle = usePeriodTitle();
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
  const title = realPeriodTitle(p);
  if (title) return title;
  if (p.fromYear != null && p.toYear != null) return `${p.fromYear}–${p.toYear}`;
  if (p.fromYear != null) return `${p.fromYear}–…`;
  if (p.toYear != null) return `…–${p.toYear}`;
  return '';
});

/**
 * Заголовок витрины: локализованная категория + период (напр. «Гражданские ·
 * 1992–н.в.»); slug (английские слова) — только технический fallback, когда
 * у типа нет ни категории, ни периода (фикс i18n-sweep: в RU не показываем EN slug).
 */
const plateTitle = computed(() => {
  const parts = [categoryName.value, periodLabel.value].filter(Boolean);
  if (parts.length > 0) return parts.join(' · ');
  const ty = data.value?.type;
  return ty ? ty.region || ty.slug : '';
});

/**
 * attrsJsonb → распарсенный объект (один раз; описание обрабатывается отдельно).
 */
const attrsRecord = computed<Record<string, unknown>>(() => {
  let raw = data.value?.type.attrsJsonb;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
});

/** EN-исходник описания из attrsJsonb (может отсутствовать). */
const rawDescription = computed(() => {
  const d = attrsRecord.value.description;
  return typeof d === 'string' ? d.trim() : '';
});

/**
 * Переводы описания типа (GET /i18n/content, задача 10): lang=ru — RU-текст,
 * lang=en — карта пустая (исходник EN), падаем на сырой attrsJsonb.description.
 * Типы без ru-перевода (артефакты импорта) описание в RU НЕ показывают —
 * иначе в RU-локали светился бы английский/CSS-мусор.
 */
const { data: descTr } = await useAsyncData(
  `plate-desc-${slug.value}`,
  () => {
    const id = data.value?.type.id;
    if (!id) return Promise.resolve(null);
    return useApi().request<{ translations: Record<string, string> }>(
      `/i18n/content?entity=plate_type&lang=${locale.value}&ids=${id}`,
    );
  },
  { watch: [locale, data], default: () => null },
);

/** Описание для витрины с учётом локали; пусто → строка не рендерится. */
const description = computed(() => {
  if (!rawDescription.value) return '';
  if (locale.value === 'ru') {
    const id = data.value?.type.id;
    return (id && descTr.value?.translations?.[`plate_type:${id}:description`]) || '';
  }
  return rawDescription.value;
});

/** URL эталон-фото: публичный эндпоинт каталога (виден гостю без JWT). */
const referenceUrl = computed(() => {
  const f = data.value?.referenceFile;
  if (!f) return null;
  return `${config.public.apiBase}/catalog/types/${encodeURIComponent(slug.value)}/reference`;
});

/** attrsJsonb → плоский список пар для отображения; description — отдельно выше. */
const attrs = computed<Array<{ key: string; value: string }>>(() =>
  Object.entries(attrsRecord.value)
    .filter(([key]) => key !== 'description')
    .map(([key, value]) => ({ key, value: formatAttrValue(value) })),
);

function formatAttrValue(value: unknown): string {
  if (value == null) return '—';
  if (Array.isArray(value)) return value.map(formatAttrValue).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

useHead({
  title: () => [plateTitle.value, countryName.value].filter(Boolean).join(' · '),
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
          class="surface-muted flex min-h-48 items-center justify-center p-8 text-center text-sm text-slate-700 dark:text-slate-300"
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
        <nav class="flex flex-wrap gap-2 text-sm text-slate-700 dark:text-slate-300">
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

        <dl class="mt-6 space-y-3 text-sm">
          <div
            v-if="description"
            class="flex gap-3"
          >
            <dt class="w-32 shrink-0 text-slate-700 dark:text-slate-300">
              {{ $t('plates.description') }}
            </dt>
            <dd class="min-w-0 break-words text-slate-900 dark:text-slate-100">
              {{ description }}
            </dd>
          </div>
          <div class="flex gap-3">
            <dt class="w-32 shrink-0 text-slate-700 dark:text-slate-300">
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
            <dt class="w-32 shrink-0 text-slate-700 dark:text-slate-300">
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
            <dt class="w-32 shrink-0 text-slate-700 dark:text-slate-300">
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
            <dt class="w-32 shrink-0 break-all text-slate-700 dark:text-slate-300">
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
            <dt class="w-32 shrink-0 text-slate-700 dark:text-slate-300">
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
          Действия (решение пользователя 2026-12-28): гость → /login; залогиненный —
          «Хочу» мгновенно (без фото, wish-флоу), остальные — форма ЛК с этим типом
          (фото обязательны — /me/collection?add=<slug>).
        -->
        <div
          class="mt-8"
          data-testid="plate-actions"
        >
          <ClientOnly>
            <template v-if="isAuthenticated">
              <p class="mb-3 text-sm text-slate-700 dark:text-slate-300">
                {{ $t('plates.actionsHint') }}
              </p>
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  class="btn-primary disabled:opacity-60"
                  :disabled="actionState.busy"
                  @click="quickWant"
                >
                  {{ actionState.busy ? '…' : $t('actions.wantBuy') }}
                </button>
                <NuxtLinkLocale
                  :to="addTypePath"
                  class="btn-secondary"
                >
                  {{ $t('actions.addToCollection') }}
                </NuxtLinkLocale>
                <NuxtLinkLocale
                  :to="addTypePath"
                  class="btn-secondary"
                >
                  {{ $t('actions.exchange') }}
                </NuxtLinkLocale>
                <NuxtLinkLocale
                  :to="addTypePath"
                  class="btn-secondary"
                >
                  {{ $t('actions.sell') }}
                </NuxtLinkLocale>
              </div>
              <p
                v-if="actionState.done === 'want'"
                class="mt-3 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:border-green-900/50 dark:bg-green-950/40 dark:text-green-300"
              >
                Добавлено в «Хочу». Список — в кабинете.
              </p>
              <p
                v-else-if="actionState.error"
                class="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
              >
                Не получилось. Попробуйте позже.
              </p>
            </template>
            <template v-else>
              <p class="mb-3 text-sm text-slate-700 dark:text-slate-300">
                {{ $t('plates.actionsHint') }}
              </p>
              <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <!-- Гость может нажать любое действие: авторизация спрашивается
                     ТОЛЬКО при попытке взаимодействия (28.12), после входа
                     возвращаем на эту же страницу витрины. -->
                <button
                  class="btn-primary"
                  @click="requireAuth"
                >
                  {{ $t('actions.addToCollection') }}
                </button>
                <button
                  class="btn-secondary"
                  @click="requireAuth"
                >
                  {{ $t('actions.wantBuy') }}
                </button>
                <button
                  class="btn-secondary"
                  @click="requireAuth"
                >
                  {{ $t('actions.exchange') }}
                </button>
                <button
                  class="btn-secondary"
                  @click="requireAuth"
                >
                  {{ $t('actions.sell') }}
                </button>
              </div>
            </template>
          </ClientOnly>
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