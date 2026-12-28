<script setup lang="ts">
import { useApi } from '~/composables/useApi';
const { t } = useI18n();
import { useAuth } from '~/composables/useAuth';
import MeNav from '~/components/MeNav.vue';

/**
 * /me/collection — коллекция в ЛК (задача 12): список своих экземпляров
 * (GET /collections?userId=*** фильтром по статусам, CRUD через
 * POST/PATCH/DELETE /collections/instances. Создание/правка: тип — поиск по
 * GET /catalog/types?q=*** номер, статус, цена (для «Продам»), фото 1–2
 * (сначала загрузка через POST /api/files → photoFileIds).
 *
 * Смена статуса сразу отражается в витрине типа (агрегаты GET /catalog/types/:slug);
 * редкость пересчитывается асинхронно (задача 09) — просто перезагружаем данные.
 */
definePageMeta({ middleware: ['auth'] });

type InstanceStatus = 'in_collection' | 'want' | 'for_exchange' | 'for_sale';

interface TypeBrief {
  id: number;
  slug: string;
  region: string | null;
  rarity: number | null;
  category: string | null;
  country: string | null;
  fromYear: number | null;
  toYear: number | null;
}
interface InstanceItem {
  id: number;
  plateTypeId: number;
  number: string;
  status: InstanceStatus;
  priceRub: number | null;
  comment: string | null;
  photoFileIds: number[];
  createdAt: string;
  type: TypeBrief | null;
}
interface CollectionView {
  userId: number;
  counts: Record<string, number>;
  total: number;
  items: InstanceItem[];
}
/** Элемент поиска типов (GET /catalog/types → items). */
interface TypeSearchItem {
  id: number;
  slug: string;
  region: string | null;
  rarity: number | null;
  category: { nameRu: string } | null;
  country?: { nameRu: string | null } | null;
  period?: { titleRu: string | null; fromYear: number | null; toYear: number | null } | null;
}
/** Выбранный тип (нормализован из поиска или из экземпляра при правке). */
interface SelectedType {
  id: number;
  slug: string;
  region: string | null;
  category: string | null;
  country: string | null;
  fromYear: number | null;
  toYear: number | null;
}

const api = useApi();
const { user } = useAuth();

// Значения — i18n-ключи (НЕ готовый текст): иначе админ-переопределения UI
// (entity='ui', /admin/i18n → «Интерфейс») не действуют на ЛК — 28.12 пользователь
// менял «Хочу»→«Ищу», а чипы/бейджи оставались с хардкодом. Рендер через $t.
const STATUS_LABELS: Record<InstanceStatus, string> = {
  in_collection: 'statuses.in_collection',
  want: 'statuses.want',
  for_exchange: 'statuses.for_exchange',
  for_sale: 'statuses.for_sale',
};
// Единая палитра статусов (задача 15, см. InstanceCard.STATUS_CLASSES):
// в коллекции — синий, хочу — оранжевый, продам — зелёный, в обмен — серый.
const STATUS_BADGES: Record<InstanceStatus, string> = {
  in_collection: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  want: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
  for_sale: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  for_exchange: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};
const FILTERS: Array<{ key: 'all' | InstanceStatus; label: string }> = [
  { key: 'all', label: 'me.all' },
  { key: 'in_collection', label: STATUS_LABELS.in_collection },
  { key: 'want', label: STATUS_LABELS.want },
  { key: 'for_exchange', label: STATUS_LABELS.for_exchange },
  { key: 'for_sale', label: STATUS_LABELS.for_sale },
];

// ── Список ──────────────────────────────────────────────────────────

const collection = ref<CollectionView | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const statusFilter = ref<'all' | InstanceStatus>('all');

const loadCollection = async () => {
  if (!user.value) return;
  loading.value = true;
  error.value = null;
  try {
    collection.value = await api.request<CollectionView>('/collections', {
      params: { userId: user.value.id },
    });
  } catch (e) {
    error.value = t('me.loadError');
    console.error(e);
  } finally {
    loading.value = false;
  }
};

// ?add=<slug> (задача A3-витрина): открыть форму добавления с этим типом.
const route = useRoute();
onMounted(async () => {
  const addSlug = route.query.add ? String(route.query.add) : null;
  if (addSlug) {
    try {
      const res = await api.request<{ items: TypeSearchItem[] }>('/catalog/types', { params: { q: addSlug, limit: 10 } });
      const exact = res.items.find((t) => t.slug === addSlug) ?? res.items[0];
      if (exact) {
        selectType(exact);
        showForm.value = true;
      }
    } catch { /* тихо: пользователь откроет форму вручную */ }
  }
  await loadCollection();
});

const filteredItems = computed(() => {
  const items = collection.value?.items ?? [];
  return statusFilter.value === 'all'
    ? items
    : items.filter((i) => i.status === statusFilter.value);
});

// ── Фото-превью: fileId → fileKey через /files/:id/meta (задача 12) ──

const photoUrls = reactive<Record<number, string>>({});
// Фото, чей стрим упал (хранилище недоступно) — показываем заглушку вместо
// битой картинки (скриншот пользователя 28.12: «Фото DEMO…» с иконкой слома).
const brokenPhotos = reactive<Record<number, boolean>>({});
const onPhotoError = (fid?: number | null) => {
  if (fid != null) brokenPhotos[fid] = true;
};
const resolvePhoto = async (fileId: number) => {
  if (photoUrls[fileId]) return;
  try {
    const meta = await api.request<{ fileKey: string }>(`/files/${fileId}/meta`);
    photoUrls[fileId] = `/api/files/stream?fileKey=${encodeURIComponent(meta.fileKey)}`;
  } catch {
    // нет доступа/файл удалён — превью не показываем
  }
};
watch(
  filteredItems,
  (items) => {
    for (const item of items) {
      for (const fid of item.photoFileIds) void resolvePhoto(fid);
    }
  },
  { immediate: true },
);

// ── Форма создания/правкки ──────────────────────────────────────────

const showForm = ref(false);
const editingId = ref<number | null>(null);
const formError = ref<string | null>(null);
const saving = ref(false);
const emptyForm = () => ({
  plateTypeId: null as number | null,
  number: '',
  status: 'in_collection' as InstanceStatus,
  priceRub: '',
  comment: '',
  photoFileIds: [] as number[],
});
const form = ref(emptyForm());
const selectedType = ref<SelectedType | null>(null);

// Поиск типа (q → GET /catalog/types?q=***
const typeQuery = ref('');
const typeResults = ref<TypeSearchItem[]>([]);
const searchingTypes = ref(false);
let typeSearchTimer: ReturnType<typeof setTimeout> | null = null;

const searchTypes = () => {
  if (typeSearchTimer) clearTimeout(typeSearchTimer);
  typeSearchTimer = setTimeout(async () => {
    const q = typeQuery.value.trim();
    if (!q) {
      typeResults.value = [];
      return;
    }
    searchingTypes.value = true;
    try {
      const res = await api.request<{ items: TypeSearchItem[] }>('/catalog/types', {
        params: { q, limit: 8 },
      });
      typeResults.value = res.items;
    } catch {
      typeResults.value = [];
    } finally {
      searchingTypes.value = false;
    }
  }, 350);
};

const selectType = (t: TypeSearchItem) => {
  selectedType.value = {
    id: t.id,
    slug: t.slug,
    region: t.region,
    category: t.category?.nameRu ?? null,
    country: t.country?.nameRu ?? null,
    fromYear: t.period?.fromYear ?? null,
    toYear: t.period?.toYear ?? null,
  };
  form.value.plateTypeId = t.id;
  typeQuery.value = '';
  typeResults.value = [];
};

const clearType = () => {
  selectedType.value = null;
  form.value.plateTypeId = null;
};

// Фото: multipart POST /api/files → id в photoFileIds (максимум 2).
const uploadingPhotos = ref(false);
const photoInput = ref<HTMLInputElement | null>(null);
const onPhotosPicked = async (e: Event) => {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  if (!files.length) return;
  formError.value = null;
  const slots = 2 - form.value.photoFileIds.length;
  if (slots <= 0) {
    formError.value = t('me.maxPhotos');
    return;
  }
  uploadingPhotos.value = true;
  try {
    for (const f of files.slice(0, slots)) {
      const fd = new FormData();
      fd.append('file', f);
      const res = await api.request<{ fileId: number }>('/files', { method: 'POST', body: fd });
      form.value.photoFileIds.push(res.fileId);
      void resolvePhoto(res.fileId);
    }
  } catch (err: any) {
    formError.value = err?.data?.message || t('me.photoUploadError');
  } finally {
    uploadingPhotos.value = false;
  }
};
const removePhoto = (idx: number) => {
  form.value.photoFileIds.splice(idx, 1);
};

const openCreate = () => {
  closeForm();
  showForm.value = true;
};

const startEdit = (item: InstanceItem) => {
  closeForm();
  editingId.value = item.id;
  form.value = {
    plateTypeId: item.plateTypeId,
    number: item.number,
    status: item.status,
    priceRub: item.priceRub != null ? String(item.priceRub) : '',
    comment: item.comment ?? '',
    photoFileIds: [...item.photoFileIds],
  };
  selectedType.value = item.type
    ? {
        id: item.type.id,
        slug: item.type.slug,
        region: item.type.region,
        category: item.type.category,
        country: item.type.country,
        fromYear: item.type.fromYear,
        toYear: item.type.toYear,
      }
    : null;
  for (const fid of item.photoFileIds) void resolvePhoto(fid);
  showForm.value = true;
  formError.value = null;
};

const closeForm = () => {
  showForm.value = false;
  editingId.value = null;
  form.value = emptyForm();
  selectedType.value = null;
  typeQuery.value = '';
  typeResults.value = [];
  formError.value = null;
};

const submitForm = async () => {
  formError.value = null;
  if (!form.value.plateTypeId) {
    formError.value = t('me.selectType');
    return;
  }
  if (!form.value.number.trim()) {
    formError.value = t('me.specifyNumber');
    return;
  }
  if (!form.value.photoFileIds.length) {
    formError.value = t('me.addPhoto');
    return;
  }
  let priceRub: number | undefined;
  if (form.value.status === 'for_sale') {
    const parsed = Number(form.value.priceRub);
    if (!form.value.priceRub.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      formError.value = t('me.salePriceRequired');
      return;
    }
    priceRub = parsed;
  }
  const body: Record<string, unknown> = {
    plateTypeId: form.value.plateTypeId,
    number: form.value.number.trim(),
    status: form.value.status,
    photoFileIds: form.value.photoFileIds,
  };
  if (priceRub !== undefined) body.priceRub = priceRub;
  if (form.value.comment.trim()) body.comment = form.value.comment.trim();
  saving.value = true;
  try {
    if (editingId.value != null) {
      await api.request(`/collections/instances/${editingId.value}`, {
        method: 'PATCH',
        body,
      });
    } else {
      await api.request('/collections/instances', { method: 'POST', body });
    }
    closeForm();
    await loadCollection();
  } catch (e: any) {
    formError.value = e?.data?.message || t('me.saveError');
  } finally {
    saving.value = false;
  }
};

const deletingId = ref<number | null>(null);
const handleDelete = async (item: InstanceItem) => {
  if (!confirm(`Удалить экземпляр «${item.number}»? Действие необратимо.`)) return;
  error.value = null;
  deletingId.value = item.id;
  try {
    await api.request(`/collections/instances/${item.id}`, { method: 'DELETE' });
    await loadCollection();
  } catch (e: any) {
    error.value = e?.data?.message || t('me.deleteError');
  } finally {
    deletingId.value = null;
  }
};

const formatDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleDateString('ru-RU');
  } catch {
    return iso;
  }
};
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <MeNav active="collection" />

    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
        Моя коллекция
      </h1>
      <button
        class="btn-primary"
        @click="openCreate"
      >
        + Добавить экземпляр
      </button>
    </div>

    <!-- Статистика и фильтр по статусам -->
    <div
      v-if="collection"
      class="mb-4 flex flex-wrap items-center gap-2"
    >
      <!-- shrink-0 + nowrap: чип не сжимается flex-контейнером (после включения
           сайдбаров в ЛК строка фильтров стала теснее — «5» вылезала за рамку). -->
      <button
        v-for="f in FILTERS"
        :key="f.key"
        class="shrink-0 whitespace-nowrap rounded-xl px-3 py-1.5 text-sm font-medium transition"
        :class="statusFilter === f.key
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'"
        @click="statusFilter = f.key"
      >
        {{ $t(f.label) }}
        <span class="ml-1 opacity-70">
          {{ f.key === 'all' ? collection.total : collection.counts[f.key] ?? 0 }}
        </span>
      </button>
    </div>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <!-- Форма создания/правкки -->
    <div
      v-if="showForm"
      class="surface-card mb-6 p-5"
    >
      <h2 class="mb-4 text-lg font-semibold text-slate-950 dark:text-white">
        {{ editingId != null ? $t('me.editTitle') : $t('me.newTitle') }}
      </h2>

      <div class="grid gap-4 md:grid-cols-2">
        <!-- Тип номера: поиск по slug/региону -->
        <div class="md:col-span-2">
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">
            Тип номера
          </label>
          <div
            v-if="selectedType"
            class="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
          >
            <span class="truncate text-slate-800 dark:text-slate-200">
              <!-- категория один раз (аудит 28.12: была и в join, и отдельным span) -->
              <span>{{ [selectedType.country, selectedType.fromYear || selectedType.toYear ? [selectedType.fromYear, selectedType.toYear].filter(Boolean).join('–') : null].filter(Boolean).join(' · ') }}</span>
              <span
                v-if="selectedType.category"
                class="text-slate-700 dark:text-slate-300"
              ><template v-if="selectedType.country || selectedType.fromYear || selectedType.toYear"> · </template>{{ selectedType.category }}</span>
              <span
                v-if="selectedType.region"
                class="text-slate-700 dark:text-slate-300"
              > · {{ selectedType.region }}</span>
            </span>
            <button
              class="shrink-0 text-sm text-red-600 hover:underline dark:text-red-300"
              @click="clearType"
            >
              Сбросить
            </button>
          </div>
          <template v-else>
            <input
              v-model="typeQuery"
              type="text"
              class="input-base"
              :placeholder="$t('me.typeSearchPlaceholder')"
              @input="searchTypes"
            >
            <ul
              v-if="typeResults.length"
              class="mt-1 max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
            >
              <li
                v-for="t in typeResults"
                :key="t.id"
              >
                <button
                  class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-800"
                  @click="selectType(t)"
                >
                  <span class="truncate text-slate-800 dark:text-slate-200">{{ [t.country?.nameRu, t.category?.nameRu, t.period?.titleRu || [t.period?.fromYear, t.period?.toYear].filter(Boolean).join('–')].filter(Boolean).join(' · ') }}</span>
                  <span class="shrink-0 text-xs text-slate-700 dark:text-slate-300">
                    {{ t.category?.nameRu }}<template v-if="t.region"> · {{ t.region }}</template>
                  </span>
                </button>
              </li>
            </ul>
            <p
              v-else-if="typeQuery.trim() && !searchingTypes"
              class="mt-1 text-sm text-slate-700 dark:text-slate-300"
            >
              Ничего не найдено — уточните запрос или создайте тип в админке (Каталог).
            </p>
          </template>
        </div>

        <div>
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">{{ $t('me.numberLabel') }}</label>
          <input
            v-model="form.number"
            type="text"
            maxlength="32"
            class="input-base"
            :placeholder="$t('me.numberPlaceholder')"
          >
        </div>

        <div>
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">{{ $t('me.statusLabel') }}</label>
          <select
            v-model="form.status"
            class="input-base"
          >
            <option
              v-for="(label, key) in STATUS_LABELS"
              :key="key"
              :value="key"
            >
              {{ $t(label) }}
            </option>
          </select>
        </div>

        <div v-if="form.status === 'for_sale'">
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">
            Цена, ₽ <span class="text-red-500">*</span>
          </label>
          <input
            v-model="form.priceRub"
            type="number"
            min="1"
            step="1"
            class="input-base"
            :placeholder="$t('me.pricePlaceholder')"
          >
        </div>

        <div class="md:col-span-2">
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">{{ $t('me.commentLabel') }}</label>
          <textarea
            v-model="form.comment"
            rows="2"
            maxlength="2000"
            class="input-base"
            :placeholder="$t('me.optionalPlaceholder')"
          />
        </div>

        <!-- Фото 1–2 -->
        <div class="md:col-span-2">
          <label class="mb-1 block text-sm font-medium text-slate-600 dark:text-slate-300">
            Фото (1–2 шт., JPG/PNG/WEBP, до 10 МБ)
          </label>
          <div class="flex flex-wrap items-center gap-2">
            <div
              v-for="(fid, idx) in form.photoFileIds"
              :key="fid"
              class="relative h-20 w-20 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700"
            >
              <img
                v-if="photoUrls[fid] && !brokenPhotos[fid]"
                :src="photoUrls[fid]"
                :alt="$t('me.photoAlt')"
                class="h-full w-full object-cover"
                @error="onPhotoError(fid)"
              >
              <div
                v-else
                class="flex h-full w-full items-center justify-center bg-slate-100 text-xs text-slate-400 dark:bg-slate-800"
              >
                #{{ fid }}
              </div>
              <button
                class="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-xs text-white"
                :title="$t('me.removePhoto')"
                @click="removePhoto(idx)"
              >
                ×
              </button>
            </div>
            <button
              v-if="form.photoFileIds.length < 2"
              class="btn-secondary h-20 w-20 !px-0"
              :disabled="uploadingPhotos"
              @click="photoInput?.click()"
            >
              {{ uploadingPhotos ? '…' : '+ Фото' }}
            </button>
            <input
              ref="photoInput"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              class="hidden"
              @change="onPhotosPicked"
            >
          </div>
        </div>
      </div>

      <div
        v-if="formError"
        class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        {{ formError }}
      </div>

      <div class="mt-4 flex gap-2">
        <button
          class="btn-primary"
          :disabled="saving"
          @click="submitForm"
        >
          {{ saving ? $t('common.saving') : $t('common.save') }}
        </button>
        <button
          class="btn-secondary"
          @click="closeForm"
        >
          Отмена
        </button>
      </div>
    </div>

    <!-- Список экземпляров -->
    <div
      v-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <p
      v-else-if="!filteredItems.length"
      class="surface-muted px-4 py-10 text-center text-sm text-slate-700 dark:text-slate-300"
    >
      {{ statusFilter === 'all' ? $t('me.emptyAll') : $t('me.emptyFilter') }}
    </p>

    <ul
      v-else
      class="grid grid-cols-1 gap-3 xl:grid-cols-2"
    >
      <li
        v-for="item in filteredItems"
        :key="item.id"
        class="surface-card flex gap-4 p-4"
      >
        <!-- Первое фото -->
        <div class="h-24 w-24 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800">
          <img
            v-if="photoUrls[item.photoFileIds[0]] && !brokenPhotos[item.photoFileIds[0]]"
            :src="photoUrls[item.photoFileIds[0]]"
            :alt="`Фото ${item.number}`"
            class="h-full w-full object-cover"
            @error="onPhotoError(item.photoFileIds[0])"
          >
          <div
            v-else
            class="flex h-full w-full items-center justify-center text-xs text-slate-400"
          >
            {{ item.photoFileIds.length && !brokenPhotos[item.photoFileIds[0]] ? `#${item.photoFileIds[0]}` : $t('me.noPhoto') }}
          </div>
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-lg font-semibold text-slate-950 dark:text-white">{{ item.number }}</span>
            <span
              class="rounded-lg px-2 py-0.5 text-xs font-medium"
              :class="STATUS_BADGES[item.status]"
            >
              {{ $t(STATUS_LABELS[item.status]) }}
            </span>
            <span
              v-if="item.status === 'for_sale' && item.priceRub != null"
              class="text-sm font-semibold text-slate-900 dark:text-white"
            >
              {{ item.priceRub.toLocaleString('ru-RU') }} ₽
            </span>
          </div>
          <p class="mt-1 truncate text-sm text-slate-600 dark:text-slate-300">
            <template v-if="item.type">
              <span
                v-if="item.type.country"
                class="font-medium"
              >{{ item.type.country }}</span>
              <span v-if="item.type.category"> · {{ item.type.category }}</span>
              <span v-if="item.type.fromYear != null || item.type.toYear != null"> · {{ [item.type.fromYear, item.type.toYear].filter(Boolean).join('–') }}</span>
              <span v-if="item.type.region"> · {{ item.type.region }}</span>
              <span v-if="item.type.rarity != null"> · {{ $t('me.rarityLabel') }} {{ item.type.rarity }}/10</span>
              <span v-else> · не оценён</span>
            </template>
            <template v-else>
              Тип #{{ item.plateTypeId }} (удалён из каталога)
            </template>
          </p>
          <p
            v-if="item.comment"
            class="mt-1 line-clamp-2 text-sm text-slate-700 dark:text-slate-300"
          >
            {{ item.comment }}
          </p>
          <p class="mt-1 text-xs text-slate-400 dark:text-slate-500">
            {{ $t('me.added') }} {{ formatDate(item.createdAt) }}
            <span v-if="item.photoFileIds.length > 1"> · {{ $t('me.photosCount') }} {{ item.photoFileIds.length }}</span>
            <template v-if="item.type">
              · <NuxtLinkLocale
                :to="`/plates/${item.type.slug}`"
                class="text-brand-600 hover:underline dark:text-brand-400"
              >
                {{ $t('me.inCatalog') }}
              </NuxtLinkLocale>
            </template>
          </p>
          <div class="mt-2 flex gap-3 text-sm">
            <button
              class="text-brand-700 hover:underline dark:text-brand-300"
              @click="startEdit(item)"
            >
              {{ $t('common.edit') }}
            </button>
            <button
              class="text-red-600 hover:underline dark:text-red-300"
              :disabled="deletingId === item.id"
              @click="handleDelete(item)"
            >
              {{ deletingId === item.id ? $t('common.deleting') : $t('common.delete') }}
            </button>
          </div>
        </div>
      </li>
    </ul>

    <p class="mt-6 text-xs text-slate-400 dark:text-slate-500">
      Смена статуса сразу видна в витрине типа (владельцы/«Хочу»/«Продам»). Редкость пересчитывается автоматически, с задержкой.
    </p>
  </div>
</template>