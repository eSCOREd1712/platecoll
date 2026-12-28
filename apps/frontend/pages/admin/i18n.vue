<script setup lang="ts">
import { useApi } from '~/composables/useApi';
// Базовые словари интерфейса (репо) — для списка всех ключей в табе «Интерфейс».
// ?raw — сырой текст JSON в обход трансформации @nuxtjs/i18n (иначе в рантайме
// приходят компилированные AST-сообщения vue-i18n вместо сырых строк).
import enRaw from '~/i18n/locales/en.json?raw';
import ruRaw from '~/i18n/locales/ru.json?raw';

const enBase: Record<string, unknown> = JSON.parse(enRaw);
const ruBase: Record<string, unknown> = JSON.parse(ruRaw);

/**
 * /admin/i18n — переводы контента и интерфейса (задачи 10/12, A1).
 *
 * Таб «Контент справочников» (задача A1): чтение GET
 * /api/admin/i18n/content-full?entity=X — все записи сущности с RU-исходником
 * (колонка) и эффективным EN (перевод ?? базовый EN-источник); обе колонки
 * предзаполнены. Правка сохраняется отдельно по каждому языку:
 * - RU — PATCH колонки сущности (/catalog/countries|periods|categories/:id);
 *   у plate_type RU-колонки нет — PUT /api/i18n/content lang=ru (source=manual);
 * - EN — PUT /api/i18n/content lang=en (source=manual; автоперевод manual
 *   не перетирает). Поиск — общий по всем четырём справочникам.
 *
 * Поля по white-листу TRANSLATABLE_FIELDS: country→name, period→title,
 * plate_type→description, type_category→name (по одному полю на сущность).
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

type Entity = 'country' | 'period' | 'plate_type' | 'type_category';

const FIELD_BY_ENTITY: Record<Entity, string> = {
  country: 'name',
  period: 'title',
  plate_type: 'description',
  type_category: 'name',
};
const ENTITY_LABELS: Record<Entity, string> = {
  country: 'Страны',
  period: 'Периоды',
  plate_type: 'Типы номеров',
  type_category: 'Категории типов',
};

interface Row {
  entityId: number;
  ru: string; // RU-исходник (колонка сущности; plate_type — translation lang=ru)
  /** Значение RU при загрузке — для детекта изменения и disabled кнопки сохранения. */
  ruInitial: string;
  en: string; // эффективный EN (перевод ?? базовый EN-источник)
  /** Значение EN при загрузке — для детекта изменения. */
  enInitial: string;
  /** Только period: FK → country.id (фильтр по стране). */
  countryId?: number;
}

/** Порядок сущностей в глобальном поиске и на вкладках. */
const ENTITY_ORDER: Entity[] = ['country', 'period', 'plate_type', 'type_category'];

/** Куда слать правку RU-колонки; plate_type колонки не имеет → PUT lang=ru. */
const RU_PATCH: Partial<Record<Entity, { path: (id: number) => string; field: string }>> = {
  country: { path: (id) => `/catalog/countries/${id}`, field: 'nameRu' },
  period: { path: (id) => `/catalog/periods/${id}`, field: 'titleRu' },
  type_category: { path: (id) => `/catalog/categories/${id}`, field: 'nameRu' },
};

const api = useApi();

const entity = ref<Entity>('country');
/** Загруженные справочники (content-full); null — ещё не загружен. */
const loaded = ref<Record<Entity, Row[] | null>>({
  country: null,
  period: null,
  plate_type: null,
  type_category: null,
});
const loading = ref(true);
const error = ref<string | null>(null);
const saveMsg = ref<string | null>(null);
/** Ключ `${entity}:${entityId}:ru|en` — какая строка/язык сейчас сохраняются. */
const savingKey = ref<string | null>(null);

// Для сущности period — выбор страны (список также показывает имена стран в поиске).
const countries = ref<Array<{ id: number; slug: string; nameRu: string | null }>>([]);
const selectedCountrySlug = ref('');

// Глобальный поиск по всем четырём справочникам (по RU/EN-значениям).
const search = ref('');
/** Доподгрузка оставшихся справочников для поиска (однократно). */
const searchFilling = ref(false);

const loadEntity = async (e: Entity): Promise<void> => {
  const res = await api.request<{
    items: Array<{ entityId: number; ru: string | null; en: string | null; countryId?: number }>;
  }>('/admin/i18n/content-full', { params: { entity: e } });
  loaded.value[e] = res.items.map((it) => ({
    entityId: it.entityId,
    ru: it.ru ?? '',
    ruInitial: it.ru ?? '',
    en: it.en ?? '',
    enInitial: it.en ?? '',
    countryId: it.countryId,
  }));
};

const loadCountries = async (): Promise<void> => {
  const list = await api.request<Array<{ id: number; slug: string; nameRu: string | null }>>('/catalog/countries');
  countries.value = list.map((c) => ({ id: c.id, slug: c.slug, nameRu: c.nameRu }));
  if (!selectedCountrySlug.value && countries.value.length) {
    selectedCountrySlug.value = countries.value[0].slug;
  }
};

const loadRows = async (): Promise<void> => {
  loading.value = true;
  error.value = null;
  saveMsg.value = null;
  try {
    await loadEntity(entity.value);
  } catch (e) {
    error.value = 'Не удалось загрузить контент справочников';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(() => {
  void loadRows();
  void loadCountries().catch((e) => console.error(e));
});

// Справочники кешируются в loaded: повторный выбор вкладки — без запроса.
watch(entity, () => {
  if (loaded.value[entity.value] === null) void loadRows();
});

// Глобальный поиск: при первом запросе догружаем оставшиеся справочники.
const missingEntities = computed(() => ENTITY_ORDER.filter((e) => loaded.value[e] === null));
watch(search, (q) => {
  if (!q.trim() || !missingEntities.value.length || searchFilling.value) return;
  searchFilling.value = true;
  const missing = missingEntities.value;
  Promise.all(missing.map((e) => loadEntity(e)))
    .catch((e) => {
      error.value = 'Не удалось загрузить справочники для поиска';
      console.error(e);
    })
    .finally(() => {
      searchFilling.value = false;
    });
});

/** Кнопка RU: disabled без изменения; plate_type требует непустое значение (PUT lang=ru, MinLength 1). */
const ruSaveDisabled = (ent: Entity, row: Row): boolean =>
  row.ru === row.ruInitial || (ent === 'plate_type' && !row.ru.trim());

/** Кнопка EN: disabled без изменения или при пустом значении (API требует ≥1 символа). */
const enSaveDisabled = (row: Row): boolean => row.en === row.enInitial || !row.en.trim();

const saveRu = async (ent: Entity, row: Row): Promise<void> => {
  savingKey.value = `${ent}:${row.entityId}:ru`;
  error.value = null;
  saveMsg.value = null;
  try {
    const ruPatch = RU_PATCH[ent];
    if (ruPatch) {
      // RU-исходник = колонка сущности (публичные страницы читают её) — PATCH справочника.
      await api.request(ruPatch.path(row.entityId), {
        method: 'PATCH',
        body: { [ruPatch.field]: row.ru.trim() },
      });
    } else {
      // plate_type: RU-колонки нет — RU-описание живёт в translation lang=ru
      // (source=manual), как в модалке типа /admin/catalog.
      await api.request('/i18n/content', {
        method: 'PUT',
        body: {
          entity: ent,
          entityId: row.entityId,
          field: FIELD_BY_ENTITY[ent],
          lang: 'ru',
          value: row.ru.trim(),
        },
      });
    }
    row.ruInitial = row.ru;
    saveMsg.value = `RU сохранён: ${ENTITY_LABELS[ent]} #${row.entityId}.`;
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить RU';
  } finally {
    savingKey.value = null;
  }
};

const saveEn = async (ent: Entity, row: Row): Promise<void> => {
  savingKey.value = `${ent}:${row.entityId}:en`;
  error.value = null;
  saveMsg.value = null;
  try {
    await api.request('/i18n/content', {
      method: 'PUT',
      body: {
        entity: ent,
        entityId: row.entityId,
        field: FIELD_BY_ENTITY[ent],
        lang: 'en',
        value: row.en.trim(),
      },
    });
    row.enInitial = row.en;
    saveMsg.value = `EN сохранён: ${ENTITY_LABELS[ent]} #${row.entityId} (source=manual).`;
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить EN';
  } finally {
    savingKey.value = null;
  }
};

// ── Отображение строк: текущая сущность или глобальный поиск ──────────

const searchActive = computed(() => search.value.trim().length > 0);

interface VisibleRow {
  ent: Entity;
  row: Row;
}

const matchesSearch = (row: Row, q: string): boolean =>
  row.ru.toLowerCase().includes(q) || row.en.toLowerCase().includes(q);

const visibleRows = computed<VisibleRow[]>(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) {
    const current = loaded.value[entity.value] ?? [];
    const countryId =
      entity.value === 'period'
        ? countries.value.find((c) => c.slug === selectedCountrySlug.value)?.id
        : undefined;
    const filtered = countryId != null ? current.filter((r) => r.countryId === countryId) : current;
    return filtered.map((row) => ({ ent: entity.value, row }));
  }
  // Поиск по всем четырём справочникам; группы идут в порядке ENTITY_ORDER.
  const out: VisibleRow[] = [];
  for (const e of ENTITY_ORDER) {
    for (const row of loaded.value[e] ?? []) {
      if (matchesSearch(row, q)) out.push({ ent: e, row });
    }
  }
  return out;
});

/** Счётчики совпадений по сущностям — бейджи на вкладках (во время поиска). */
const matchCounts = computed<Record<Entity, number>>(() => {
  const out: Record<Entity, number> = { country: 0, period: 0, plate_type: 0, type_category: 0 };
  if (!searchActive.value) return out;
  const q = search.value.trim().toLowerCase();
  for (const e of ENTITY_ORDER) {
    out[e] = (loaded.value[e] ?? []).filter((row) => matchesSearch(row, q)).length;
  }
  return out;
});

/** Имя страны для строк периодов (колонка «Справочник» в результатах поиска). */
const countryNameById = computed(() => {
  const map = new Map<number, string>();
  for (const c of countries.value) map.set(c.id, c.nameRu || c.slug);
  return map;
});

// ── Таб «Интерфейс»: переопределения UI-строк (Бэклог №1) ────────────
// Хранение: translation entity='ui' (field=dotted-ключ, source=manual); фронт
// накладывает их поверх базовых словарей после рендера (plugins/ui-overrides).
// Пустое значение при PUT → бэкенд удаляет строку («Сбросить»).

type UiLang = 'ru' | 'en';

const tab = ref<'content' | 'ui'>('content');
const uiLang = ref<UiLang>('en');
const uiSearch = ref('');
const uiOverrides = ref<Record<string, string>>({});
const uiDrafts = ref<Record<string, string>>({});
const uiLoading = ref(false);
const uiError = ref<string | null>(null);
const uiSaveMsg = ref<string | null>(null);

/** Базовый словарь → плоская карта dotted-ключей ('catalog.filterForm').
 * Разворачиваются только plain-объекты: массивы — как значения, не ключи
 * (иначе в списке фантомные key.0/key.1 — тот же класс бага, что AST-листья). */
function flattenDict(dict: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(dict)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flattenDict(v as Record<string, unknown>, key));
    } else {
      out[key] = String(v ?? '');
    }
  }
  return out;
}

const baseByKey = computed<Record<string, string>>(() =>
  flattenDict(
    uiLang.value === 'en'
      ? (enBase as unknown as Record<string, unknown>)
      : (ruBase as unknown as Record<string, unknown>),
  ),
);

interface UiRow {
  key: string;
  base: string;
  overridden: boolean;
  /** Эффективное значение: override ?? base. */
  effective: string;
}

const uiRows = computed<UiRow[]>(() => {
  const q = uiSearch.value.trim().toLowerCase();
  const matches = (key: string, base: string, effective: string): boolean =>
    !q || key.toLowerCase().includes(q) || effective.toLowerCase().includes(q) || base.toLowerCase().includes(q);
  const out: UiRow[] = [];

  // По умолчанию — только переопределённые строки (то, что введено через форму):
  // полный словарь ~4000 ключей рендерить полями нельзя ни по памяти, ни по UX.
  for (const [key, override] of Object.entries(uiOverrides.value)) {
    const base = baseByKey.value[key] ?? '';
    if (matches(key, base, override)) out.push({ key, base, overridden: true, effective: override });
  }

  // Поиск открывает и базовые ключи (ещё не переопределённые) — так находится
  // и редактируется ЛЮБАЯ надпись интерфейса, хотя по умолчанию она скрыта.
  if (q) {
    for (const [key, base] of Object.entries(baseByKey.value)) {
      if (uiOverrides.value[key] !== undefined) continue;
      if (key.toLowerCase().includes(q) || base.toLowerCase().includes(q)) {
        out.push({ key, base, overridden: false, effective: base });
      }
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
});

const loadUiOverrides = async (): Promise<void> => {
  uiLoading.value = true;
  uiError.value = null;
  try {
    const res = await api.request<{ translations?: Record<string, string> }>('/i18n/content', {
      params: { entity: 'ui', lang: uiLang.value },
    });
    uiOverrides.value = res.translations ?? {};
    // Инпуты показывают текущее эффективное значение (override ?? base).
    const drafts: Record<string, string> = {};
    for (const [key, base] of Object.entries(baseByKey.value)) {
      drafts[key] = uiOverrides.value[key] ?? base;
    }
    uiDrafts.value = drafts;
  } catch (e) {
    console.error(e);
    uiError.value = 'Не удалось загрузить переопределения UI-строк';
  } finally {
    uiLoading.value = false;
  }
};

watch(
  [tab, uiLang],
  ([t]) => {
    if (t === 'ui') void loadUiOverrides();
  },
  { immediate: true },
);

// Какая строка сейчас сохраняется/сбрасывается (spinner на нужной кнопке).
const uiEditingKey = ref<string | null>(null);

const uiPut = (field: string, value: string): Promise<unknown> =>
  api.request('/i18n/content', {
    method: 'PUT',
    body: { entity: 'ui', field, lang: uiLang.value, value },
  });

const saveUiRow = async (row: UiRow): Promise<void> => {
  uiEditingKey.value = row.key;
  uiError.value = null;
  uiSaveMsg.value = null;
  try {
    await uiPut(row.key, uiDrafts.value[row.key] ?? '');
    uiSaveMsg.value = `«${row.key}» сохранено (${uiLang.value.toUpperCase()}, source=manual).`;
    await loadUiOverrides();
  } catch (e: any) {
    uiError.value = e?.data?.message || 'Не удалось сохранить переопределение';
  } finally {
    uiEditingKey.value = null;
  }
};

const resetUiRow = async (row: UiRow): Promise<void> => {
  uiEditingKey.value = row.key;
  uiError.value = null;
  uiSaveMsg.value = null;
  try {
    // Пустое значение → бэкенд удаляет строку override (вернём базовый словарь).
    await uiPut(row.key, '');
    uiSaveMsg.value = `Переопределение «${row.key}» сброшено к базовому значению.`;
    await loadUiOverrides();
  } catch (e: any) {
    uiError.value = e?.data?.message || 'Не удалось сбросить переопределение';
  } finally {
    uiEditingKey.value = null;
  }
};
</script>

<template>
  <div>
    <h1 class="mb-1 text-2xl font-semibold text-slate-950 dark:text-white">
      Переводы
    </h1>
    <p class="mb-4 text-sm text-slate-700 dark:text-slate-300">
      Обе колонки предзаполнены: RU — исходник (колонки стран/периодов/категорий; RU-описание
      типов — перевод lang=ru), EN — перевод или базовый EN-источник (страна→nameEn,
      период→titleEn, категория→nameEn, тип→attrsJsonb.description). Любое значение правится
      и сохраняется отдельно по языку (кнопки RU/EN в строке); EN пишется как source=manual —
      автоперевод ручную правку не перетирает. Поиск общий по всем четырём справочникам.
      Таб «Интерфейс» — надписи самого сайта (UI-строки).
    </p>

    <!-- Табы: контент справочников / строки интерфейса (Бэклог №1) -->
    <div
      class="mb-4 flex gap-1 border-b border-slate-200 dark:border-slate-800"
      role="tablist"
    >
      <button
        class="border-b-2 px-3 py-2 text-sm font-medium transition"
        :class="tab === 'content'
          ? 'border-brand-600 text-brand-700 dark:text-brand-400'
          : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'"
        role="tab"
        :aria-selected="tab === 'content'"
        @click="tab = 'content'"
      >
        Контент справочников
      </button>
      <button
        class="border-b-2 px-3 py-2 text-sm font-medium transition"
        :class="tab === 'ui'
          ? 'border-brand-600 text-brand-700 dark:text-brand-400'
          : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'"
        role="tab"
        :aria-selected="tab === 'ui'"
        @click="tab = 'ui'"
      >
        Интерфейс
      </button>
    </div>

    <div v-show="tab === 'content'">
      <!-- Выбор сущности + общий поиск по всем справочникам -->
      <div class="mb-4 flex flex-wrap items-center gap-2">
        <button
          v-for="(label, key) in ENTITY_LABELS"
          :key="key"
          class="rounded-xl px-3 py-1.5 text-sm font-medium transition"
          :class="entity === key
            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
            : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'"
          @click="entity = key as Entity"
        >
          {{ label }}<span
            v-if="searchActive"
            class="ml-1 rounded-full bg-slate-200 px-1.5 text-[10px] font-normal dark:bg-slate-700"
            :title="`Совпадений в справочнике: ${matchCounts[key as Entity]}`"
          >{{ matchCounts[key as Entity] }}</span>
        </button>
        <select
          v-if="entity === 'period' && countries.length && !searchActive"
          v-model="selectedCountrySlug"
          class="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          title="Фильтр периодов по стране (когда поиск пуст)"
        >
          <option
            v-for="c in countries"
            :key="c.slug"
            :value="c.slug"
          >
            {{ c.nameRu || c.slug }}
          </option>
        </select>
        <input
          v-model="search"
          type="search"
          placeholder="Поиск по всем справочникам (RU/EN)…"
          class="w-72 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
        <span
          v-if="searchFilling"
          class="text-xs text-slate-400"
        >
          Загрузка справочников для поиска…
        </span>
        <span
          v-else-if="searchActive"
          class="text-xs text-slate-400"
        >
          Совпадений: {{ visibleRows.length }} — поиск идёт по всем четырём справочникам
        </span>
      </div>

      <div
        v-if="error"
        class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        {{ error }}
      </div>
      <div
        v-if="saveMsg"
        class="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
      >
        {{ saveMsg }}
      </div>

      <div
        v-if="loading"
        class="flex justify-center py-10"
      >
        <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>

      <template v-else>
        <p
          v-if="!visibleRows.length"
          class="mb-4 rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
        >
          {{ searchActive ? 'Ничего не найдено — измените запрос.' : 'Записей нет.' }}
        </p>

        <div class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table class="w-full min-w-[760px] text-left text-sm">
            <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th
                  v-if="searchActive"
                  class="px-4 py-3"
                >
                  Справочник
                </th>
                <th class="px-4 py-3">
                  ID
                </th>
                <th class="px-4 py-3">
                  RU (исходник)
                </th>
                <th class="px-4 py-3">
                  EN (перевод / базовый источник)
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              <tr
                v-for="{ ent, row } in visibleRows"
                :key="`${ent}:${row.entityId}`"
              >
                <td
                  v-if="searchActive"
                  class="px-4 py-2 align-top whitespace-nowrap text-slate-500 dark:text-slate-400"
                >
                  {{ ENTITY_LABELS[ent] }}
                  <template v-if="ent === 'period' && row.countryId">
                    · {{ countryNameById.get(row.countryId) ?? `#${row.countryId}` }}
                  </template>
                </td>
                <td class="px-4 py-2 align-top text-slate-500">
                  #{{ row.entityId }}
                </td>
                <td class="max-w-64 px-4 py-2 align-top">
                  <input
                    v-model="row.ru"
                    type="text"
                    maxlength="200"
                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    :title="ent === 'plate_type'
                      ? 'RU-описание типа: translation lang=ru (source=manual)'
                      : 'RU-исходник: колонка сущности (публичные страницы читают её)'"
                  >
                  <button
                    class="mt-1 rounded-lg bg-slate-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-40 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-white"
                    :disabled="ruSaveDisabled(ent, row) || savingKey === `${ent}:${row.entityId}:ru`"
                    :title="ent === 'plate_type'
                      ? 'Сохранить RU-описание типа (translation lang=ru)'
                      : 'Сохранить RU-исходник (PATCH колонки сущности)'"
                    @click="saveRu(ent, row)"
                  >
                    {{ savingKey === `${ent}:${row.entityId}:ru` ? 'Сохранение…' : 'Сохранить RU' }}
                  </button>
                </td>
                <td class="max-w-96 px-4 py-2 align-top">
                  <input
                    v-model="row.en"
                    type="text"
                    maxlength="2000"
                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    title="EN: перевод (source=manual) или базовый EN-источник; пустое значение сохранить нельзя (API требует ≥1 символа)"
                    placeholder="Английский перевод…"
                  >
                  <button
                    class="mt-1 rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-40"
                    :disabled="enSaveDisabled(row) || savingKey === `${ent}:${row.entityId}:en`"
                    title="Сохранить EN-перевод (PUT /i18n/content, source=manual)"
                    @click="saveEn(ent, row)"
                  >
                    {{ savingKey === `${ent}:${row.entityId}:en` ? 'Сохранение…' : 'Сохранить EN' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p class="mt-3 text-xs text-slate-400">
          RU стран/периодов/категорий — колонка сущности (сохраняется PATCH'ом, его читают
          публичные страницы); RU-описание типов — translation lang=ru. EN — перевод
          (source=manual; автоперевод ручную правку не перетирает) либо базовый EN-источник
          (страна→nameEn, период→titleEn, категория→nameEn, тип→attrsJsonb.description).
          Кнопки сохранения активны при изменении значения; пустой EN сохранить нельзя.
        </p>
      </template>
    </div>

    <!-- ── Таб «Интерфейс»: переопределённые строки (по умолчанию) + поиск по всем ключам ── -->
    <div v-show="tab === 'ui'">
      <div class="mb-4 flex flex-wrap items-center gap-2">
        <button
          v-for="lang in (['ru', 'en'] as const)"
          :key="lang"
          class="rounded-xl px-3 py-1.5 text-sm font-medium uppercase transition"
          :class="uiLang === lang
            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
            : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'"
          @click="uiLang = lang"
        >
          {{ lang }}
        </button>
        <input
          v-model="uiSearch"
          type="search"
          placeholder="Поиск по ключу или значению…"
          class="w-64 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
        <span class="text-xs text-slate-400">
          Переопределено: {{ Object.keys(uiOverrides).length }} из {{ Object.keys(baseByKey).length }};
          показаны только переопределённые — поиск найдёт и остальные ключи
        </span>
      </div>

      <div
        v-if="uiError"
        class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        {{ uiError }}
      </div>
      <div
        v-if="uiSaveMsg"
        class="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
      >
        {{ uiSaveMsg }}
      </div>

      <div
        v-if="uiLoading"
        class="flex justify-center py-10"
      >
        <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>

      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[760px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                Ключ
              </th>
              <th class="px-4 py-3">
                Базовое ({{ uiLang.toUpperCase() }})
              </th>
              <th class="px-4 py-3">
                Текущее значение
              </th>
              <th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="row in uiRows"
              :key="row.key"
            >
              <td class="px-4 py-2 align-top">
                <code class="font-mono text-xs break-all text-slate-600 dark:text-slate-300">{{ row.key }}</code>
              </td>
              <td class="max-w-52 px-4 py-2 align-top">
                <span
                  class="block truncate text-slate-500 dark:text-slate-400"
                  :title="row.base"
                >{{ row.base }}</span>
              </td>
              <td class="px-4 py-2">
                <div class="flex items-center gap-2">
                  <input
                    v-model="uiDrafts[row.key]"
                    type="text"
                    maxlength="500"
                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    :placeholder="row.base"
                  >
                  <span
                    v-if="row.overridden"
                    class="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:bg-amber-900/40 dark:text-amber-200"
                    title="Есть переопределение в БД (source=manual)"
                  >переопределено</span>
                </div>
              </td>
              <td class="px-4 py-2 whitespace-nowrap align-top">
                <div class="flex gap-1">
                  <button
                    class="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                    :disabled="uiEditingKey === row.key"
                    @click="saveUiRow(row)"
                  >
                    {{ uiEditingKey === row.key ? '…' : 'Сохранить' }}
                  </button>
                  <button
                    v-if="row.overridden"
                    class="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    :disabled="uiEditingKey === row.key"
                    title="Удалить переопределение — значение вернётся к базовому словарю"
                    @click="resetUiRow(row)"
                  >
                    Сбросить
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!uiRows.length">
              <td
                colspan="4"
                class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400"
              >
                Переопределений ещё нет — введите в поиск ключ или надпись, чтобы
                найти и переопределить любую строку интерфейса.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p class="mt-3 text-xs text-slate-400">
        Переопределения живут в БД (entity='ui') и переживают деплой; фронт накладывает их
        поверх базовых словарей i18n/locales/*.json после рендера страницы. Пустое значение
        при сохранении удаляет переопределение.
      </p>
    </div>
  </div>
</template>