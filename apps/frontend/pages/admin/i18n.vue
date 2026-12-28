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
 * /admin/i18n — ручные правки переводов (задача 12, API задачи 10):
 * чтение GET /api/i18n/content?entity=&lang=en (карта «entity:id:field»),
 * запись PUT /api/i18n/content (upsert source='manual'; автоперевод manual
 * не перетирает). Две стороны строки:
 * - RU (исходник) — колонки справочников: правится здесь же через PATCH
 *   сущности (/catalog/countries|periods|categories/:id), публичные страницы
 *   читают именно их;
 * - EN (перевод) — PUT /api/i18n/content.
 *
 * Поля по white-листу TRANSLATABLE_FIELDS: country→name, period→title,
 * plate_type→description, type_category→name (по одному полю на сущность).
 * У plate_type RU-описание (attrsJsonb.description — исходник EN) правится
 * в модалке типа (/admin/catalog → Типы → Правка); здесь — только переводы
 * (+ ручной ввод id).
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth'],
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
  ru: string; // исходник (пусто — нет публичного источника)
  /** Исходник можно править здесь (PATCH сущности): есть у стран/периодов/категорий. */
  ruEditable: boolean;
  /** Значение исходника при загрузке — для детекта изменения перед PATCH. */
  ruInitial: string;
  en: string; // текущий перевод (пусто — ещё не переведено)
}

/** Куда слать правку RU-исходника (колонка сущности; plate_type — см. шапку). */
const RU_PATCH: Partial<Record<Entity, { path: (id: number) => string; field: string }>> = {
  country: { path: (id) => `/catalog/countries/${id}`, field: 'nameRu' },
  period: { path: (id) => `/catalog/periods/${id}`, field: 'titleRu' },
  type_category: { path: (id) => `/catalog/categories/${id}`, field: 'nameRu' },
};

const api = useApi();

const entity = ref<Entity>('country');
const rows = ref<Row[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const saveMsg = ref<string | null>(null);
const savingKey = ref<string | null>(null);

// Для сущности period — выбор страны (периоды читаются через /catalog/countries/:slug).
const countries = ref<Array<{ id: number; slug: string; nameRu: string | null }>>([]);
const selectedCountrySlug = ref('');

// Ручное добавление перевода (для plate_type без публичного списка RU).
const manualId = ref('');

const loadTranslations = async (): Promise<Record<string, string>> => {
  const res = await api.request<{ lang: string; count: number; translations: Record<string, string> }>(
    '/i18n/content',
    { params: { entity: entity.value, lang: 'en' } },
  );
  return res.translations ?? {};
};

const loadRows = async () => {
  loading.value = true;
  error.value = null;
  saveMsg.value = null;
  try {
    const map = await loadTranslations();
    const next: Row[] = [];

    if (entity.value === 'country') {
      const list = await api.request<Array<{ id: number; slug: string; nameRu: string | null }>>('/catalog/countries');
      countries.value = list.map((c) => ({ id: c.id, slug: c.slug, nameRu: c.nameRu }));
      if (!selectedCountrySlug.value && countries.value.length) {
        selectedCountrySlug.value = countries.value[0].slug;
      }
      for (const c of list) {
        next.push({
          entityId: c.id,
          ru: c.nameRu ?? '',
          ruEditable: true,
          ruInitial: c.nameRu ?? '',
          en: map[`country:${c.id}:name`] ?? '',
        });
      }
    } else if (entity.value === 'type_category') {
      const list = await api.request<Array<{ id: number; slug: string; nameRu: string }>>('/catalog/categories');
      for (const c of list) {
        next.push({
          entityId: c.id,
          ru: c.nameRu,
          ruEditable: true,
          ruInitial: c.nameRu,
          en: map[`type_category:${c.id}:name`] ?? '',
        });
      }
    } else if (entity.value === 'period') {
      if (!countries.value.length) {
        const list = await api.request<Array<{ id: number; slug: string; nameRu: string | null }>>('/catalog/countries');
        countries.value = list.map((c) => ({ id: c.id, slug: c.slug, nameRu: c.nameRu }));
        if (!selectedCountrySlug.value && countries.value.length) {
          selectedCountrySlug.value = countries.value[0].slug;
        }
      }
      if (selectedCountrySlug.value) {
        const detail = await api.request<{ periods: Array<{ id: number; titleRu: string | null }> }>(
          `/catalog/countries/${encodeURIComponent(selectedCountrySlug.value)}`,
        );
        for (const p of detail.periods ?? []) {
          next.push({
            entityId: p.id,
            ru: p.titleRu ?? '',
            ruEditable: true,
            ruInitial: p.titleRu ?? '',
            en: map[`period:${p.id}:title`] ?? '',
          });
        }
        // Плюс уже сохранённые переводы периодов других стран (RU-источник не загружен).
        for (const [key, value] of Object.entries(map)) {
          const parts = key.split(':');
          if (parts[0] !== 'period' || parts[2] !== 'title') continue;
          const pid = Number(parts[1]);
          if (!next.some((r) => r.entityId === pid)) {
            next.push({ entityId: pid, ru: '', ruEditable: false, ruInitial: '', en: value });
          }
        }
      }
    } else {
      // plate_type: RU-описание (attrsJsonb.description) в публичном списке не
      // отдаётся и правится в модалке типа — здесь показываем существующие переводы;
      // новый можно добавить по id.
      for (const [key, value] of Object.entries(map)) {
        const parts = key.split(':');
        if (parts[0] !== 'plate_type' || parts[2] !== 'description') continue;
        next.push({ entityId: Number(parts[1]), ru: '', ruEditable: false, ruInitial: '', en: value });
      }
    }
    next.sort((a, b) => a.entityId - b.entityId);
    rows.value = next;
  } catch (e) {
    error.value = 'Не удалось загрузить переводы';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(loadRows);

watch(entity, () => {
  void loadRows();
});
watch(selectedCountrySlug, () => {
  if (entity.value === 'period') void loadRows();
});

const saveRow = async (row: Row) => {
  const key = String(row.entityId);
  savingKey.value = key;
  error.value = null;
  saveMsg.value = null;
  try {
    // RU-исходник (колонка сущности) — если менялся: PATCH справочника до перевода.
    const ruPatch = RU_PATCH[entity.value];
    let ruSaved = false;
    if (ruPatch && row.ruEditable && row.ru !== row.ruInitial) {
      await api.request(ruPatch.path(row.entityId), {
        method: 'PATCH',
        body: { [ruPatch.field]: row.ru.trim() },
      });
      ruSaved = true;
    }
    await api.request('/i18n/content', {
      method: 'PUT',
      body: {
        entity: entity.value,
        entityId: row.entityId,
        field: FIELD_BY_ENTITY[entity.value],
        value: row.en,
      },
    });
    saveMsg.value =
      (ruSaved ? `RU-исходник #${row.entityId} обновлён. ` : '') +
      `Перевод #${row.entityId} сохранён (source=manual).`;
    await loadRows();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить перевод';
  } finally {
    savingKey.value = null;
  }
};

const addManual = async () => {
  const id = Number(manualId.value.trim());
  if (!Number.isInteger(id) || id < 1) {
    error.value = 'Укажите числовой id сущности';
    return;
  }
  const existing = rows.value.find((r) => r.entityId === id);
  if (existing) {
    error.value = null;
    saveMsg.value = null;
    existing.en = '';
    return;
  }
  rows.value.push({ entityId: id, ru: '', ruEditable: false, ruInitial: '', en: '' });
  rows.value.sort((a, b) => a.entityId - b.entityId);
  manualId.value = '';
};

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
      Две стороны строки: RU-исходник (колонки справочников — countries/periods/categories,
      правятся здесь же) и EN-перевод (PUT /i18n/content, source=manual; автоперевод ручную
      правку не перетирает; нет перевода — на фронте RU-fallback). RU-описание типов —
      в модалке типа (/admin/catalog). Таб «Интерфейс» — надписи самого сайта (UI-строки).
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
      <!-- Выбор сущности -->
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
          {{ label }}
        </button>
        <select
          v-if="entity === 'period' && countries.length"
          v-model="selectedCountrySlug"
          class="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          <option
            v-for="c in countries"
            :key="c.slug"
            :value="c.slug"
          >
            {{ c.nameRu || c.slug }}
          </option>
        </select>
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
          v-if="!rows.length"
          class="mb-4 rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
        >
          Записей нет{{ entity === 'plate_type' ? ' — добавьте id типа ниже' : '' }}.
        </p>

        <div class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table class="w-full min-w-[640px] text-left text-sm">
            <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
              <tr>
                <th class="px-4 py-3">
                  ID
                </th>
                <th class="px-4 py-3">
                  RU (исходник, правится здесь)
                </th>
                <th class="px-4 py-3">
                  EN (перевод, поле «{{ FIELD_BY_ENTITY[entity] }}»)
                </th>
                <th class="px-4 py-3" />
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
              <tr
                v-for="row in rows"
                :key="row.entityId"
              >
                <td class="px-4 py-2 text-slate-500">
                  #{{ row.entityId }}
                </td>
                <td class="max-w-56 px-4 py-2">
                  <input
                    v-if="row.ruEditable"
                    v-model="row.ru"
                    type="text"
                    maxlength="200"
                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    title="RU-исходник: колонка сущности (публичные страницы читают её)"
                  >
                  <span
                    v-else-if="row.ru"
                    class="block truncate text-slate-700 dark:text-slate-300"
                    :title="row.ru"
                  >{{ row.ru }}</span>
                  <span
                    v-else
                    class="text-xs text-slate-300 dark:text-slate-600"
                    :title="entity === 'plate_type'
                      ? 'RU-описание типа правится в модалке типа: /admin/catalog → Типы → Правка'
                      : 'RU-исходник не загружен (выберите страну для periods)'"
                  >—</span>
                </td>
                <td class="px-4 py-2">
                  <input
                    v-model="row.en"
                    type="text"
                    maxlength="2000"
                    class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    placeholder="Английский перевод…"
                  >
                </td>
                <td class="px-4 py-2 whitespace-nowrap">
                  <button
                    class="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                    :disabled="savingKey === String(row.entityId)"
                    @click="saveRow(row)"
                  >
                    {{ savingKey === String(row.entityId) ? '…' : 'Сохранить' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Ручное добавление строки (plate_type и другие без публичного списка) -->
        <div class="mt-4 flex items-center gap-2">
          <input
            v-model="manualId"
            type="number"
            min="1"
            placeholder="ID сущности"
            class="w-36 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          >
          <button
            class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="addManual"
          >
            Добавить строку
          </button>
          <span class="text-xs text-slate-400">
            Для типов номер Description хранится в attrsJsonb и в публичном списке не отображается.
          </span>
        </div>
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