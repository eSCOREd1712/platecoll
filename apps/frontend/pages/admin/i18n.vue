<script setup lang="ts">
import { useApi } from '~/composables/useApi';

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
      в модалке типа (/admin/catalog).
    </p>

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
</template>