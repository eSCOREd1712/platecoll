<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/catalog — CRUD справочника (задача 12, API задач 03/20):
 * страны, периоды, типы номеров, категории типов. Плюс фото-эталон типа
 * (upload → PATCH referenceFileId), ручная редкость, bulk-редкость пачкой
 * и bulk-удаление (задача 20). Все мутации пишет бэкенд в audit_log.
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

type Tab = 'countries' | 'periods' | 'types' | 'categories';

interface CountryRow {
  id: number;
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  continent: string | null;
  status: string | null;
  sort: number;
  typesCount: number;
}
interface PeriodRow {
  id: number;
  fromYear: number | null;
  toYear: number | null;
  titleRu: string | null;
  titleEn: string | null;
}
interface CategoryRow {
  id: number;
  slug: string;
  nameRu: string;
  nameEn: string;
  isSystem: boolean;
}
interface TypeItem {
  id: number;
  slug: string;
  periodId: number;
  typeCategoryId: number;
  form: string | null;
  region: string | null;
  rarity: number | null;
  rarityManual: boolean;
  referenceFileId: number | null;
  category: { id: number; slug: string; nameRu: string } | null;
  /** Период в списочном ответе: годы для полей правки модалки типа. */
  period: { titleRu: string | null; titleEn: string | null; fromYear: number | null; toYear: number | null } | null;
}

const api = useApi();

const tab = ref<Tab>('countries');
const error = ref<string | null>(null);
const okMsg = ref<string | null>(null);

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'countries', label: 'Страны' },
  { key: 'periods', label: 'Периоды' },
  { key: 'types', label: 'Типы номеров' },
  { key: 'categories', label: 'Категории' },
];

// ── Страна ──────────────────────────────────────────────────────────

const countries = ref<CountryRow[]>([]);
const countriesLoading = ref(true);
const showCountryForm = ref(false);
const editingCountryId = ref<number | null>(null);
const countryForm = ref({ nameRu: '', nameEn: '', code: '', continent: '', status: 'current', sort: '' });
const countrySaving = ref(false);

const loadCountries = async () => {
  countriesLoading.value = true;
  try {
    countries.value = await api.request<CountryRow[]>('/catalog/countries');
  } catch (e) {
    error.value = 'Не удалось загрузить страны';
    console.error(e);
  } finally {
    countriesLoading.value = false;
  }
};

const openCountryCreate = () => {
  editingCountryId.value = null;
  countryForm.value = { nameRu: '', nameEn: '', code: '', continent: 'eu', status: 'current', sort: '' };
  showCountryForm.value = true;
};
const openCountryEdit = (c: CountryRow) => {
  editingCountryId.value = c.id;
  countryForm.value = {
    nameRu: c.nameRu ?? '',
    nameEn: c.nameEn ?? '',
    code: c.code ?? '',
    continent: c.continent ?? '',
    status: c.status ?? 'current',
    sort: String(c.sort ?? ''),
  };
  showCountryForm.value = true;
};
const saveCountry = async () => {
  if (!countryForm.value.nameRu.trim() && !countryForm.value.nameEn.trim()) {
    error.value = 'Укажите хотя бы одно название (RU или EN)';
    return;
  }
  countrySaving.value = true;
  error.value = null;
  try {
    const body: Record<string, unknown> = {
      nameRu: countryForm.value.nameRu.trim() || undefined,
      nameEn: countryForm.value.nameEn.trim() || undefined,
      code: countryForm.value.code.trim().toUpperCase() || undefined,
      continent: countryForm.value.continent.trim() || undefined,
      status: countryForm.value.status,
    };
    if (countryForm.value.sort.trim() !== '') body.sort = Number(countryForm.value.sort);
    if (editingCountryId.value != null) {
      await api.request(`/catalog/countries/${editingCountryId.value}`, { method: 'PATCH', body });
    } else {
      await api.request('/catalog/countries', { method: 'POST', body });
    }
    showCountryForm.value = false;
    okMsg.value = 'Страна сохранена';
    await Promise.all([loadCountries(), loadTypes()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить страну';
  } finally {
    countrySaving.value = false;
  }
};
const deleteCountry = async (c: CountryRow) => {
  if (!confirm(`Удалить страну «${c.nameRu || c.slug}»? Сначала удалите её периоды и типы.`)) return;
  error.value = null;
  try {
    await api.request(`/catalog/countries/${c.id}`, { method: 'DELETE' });
    okMsg.value = 'Страна удалена';
    await Promise.all([loadCountries(), loadTypes()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось удалить страну';
  }
};

// ── Период ──────────────────────────────────────────────────────────

const periods = ref<PeriodRow[]>([]);
const periodsLoading = ref(false);
const periodCountrySlug = ref('');
const showPeriodForm = ref(false);
const editingPeriodId = ref<number | null>(null);
const periodForm = ref({ fromYear: '', toYear: '', titleRu: '', titleEn: '' });
const periodSaving = ref(false);

const loadPeriods = async () => {
  if (!periodCountrySlug.value) {
    periods.value = [];
    return;
  }
  periodsLoading.value = true;
  try {
    const detail = await api.request<{ periods: PeriodRow[] }>(
      `/catalog/countries/${encodeURIComponent(periodCountrySlug.value)}`,
    );
    periods.value = detail.periods ?? [];
  } catch (e) {
    error.value = 'Не удалось загрузить периоды';
    console.error(e);
  } finally {
    periodsLoading.value = false;
  }
};

watch(periodCountrySlug, loadPeriods);

const currentPeriodCountry = computed(
  () => countries.value.find((c) => c.slug === periodCountrySlug.value) ?? null,
);

const openPeriodCreate = () => {
  if (!currentPeriodCountry.value) {
    error.value = 'Сначала выберите страну';
    return;
  }
  editingPeriodId.value = null;
  periodForm.value = { fromYear: '', toYear: '', titleRu: '', titleEn: '' };
  showPeriodForm.value = true;
};
const openPeriodEdit = (p: PeriodRow) => {
  editingPeriodId.value = p.id;
  periodForm.value = {
    fromYear: p.fromYear != null ? String(p.fromYear) : '',
    toYear: p.toYear != null ? String(p.toYear) : '',
    titleRu: p.titleRu ?? '',
    titleEn: p.titleEn ?? '',
  };
  showPeriodForm.value = true;
};
const savePeriod = async () => {
  if (!currentPeriodCountry.value) {
    error.value = 'Сначала выберите страну';
    return;
  }
  periodSaving.value = true;
  error.value = null;
  try {
    // Явные null — очистка полей (UpdatePeriodDto принимает null: @IsOptional
    // пропускает null мимо валидаторов; без этого правка не стирала бы годы).
    const body: Record<string, unknown> = {
      countryId: currentPeriodCountry.value.id,
      titleRu: periodForm.value.titleRu.trim() || null,
      titleEn: periodForm.value.titleEn.trim() || null,
      fromYear: periodForm.value.fromYear.trim() !== '' ? Number(periodForm.value.fromYear) : null,
      toYear: periodForm.value.toYear.trim() !== '' ? Number(periodForm.value.toYear) : null,
    };
    if (editingPeriodId.value != null) {
      await api.request(`/catalog/periods/${editingPeriodId.value}`, { method: 'PATCH', body });
    } else {
      await api.request('/catalog/periods', { method: 'POST', body });
    }
    showPeriodForm.value = false;
    okMsg.value = 'Период сохранён';
    await loadPeriods();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить период';
  } finally {
    periodSaving.value = false;
  }
};
const deletePeriod = async (p: PeriodRow) => {
  if (!confirm(`Удалить период ${p.fromYear ?? '?'}–${p.toYear ?? '?'}? Сначала удалите его типы.`)) return;
  error.value = null;
  try {
    await api.request(`/catalog/periods/${p.id}`, { method: 'DELETE' });
    okMsg.value = 'Период удалён';
    await Promise.all([loadPeriods(), loadTypes()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось удалить период';
  }
};

// ── Категория ───────────────────────────────────────────────────────

const categories = ref<CategoryRow[]>([]);
const categoriesLoading = ref(true);
const showCategoryForm = ref(false);
const editingCategoryId = ref<number | null>(null);
const categoryForm = ref({ nameRu: '', nameEn: '', slug: '' });
const categorySaving = ref(false);

const loadCategories = async () => {
  categoriesLoading.value = true;
  try {
    // Публичный GET /catalog/categories (задача 12): id/slug/nameRu/nameEn.
    // isSystem приходит только полным списком админа — здесь его нет,
    // поэтому системные категории помечаем по presence в seed-наборе нельзя;
    // protection остаётся на сервисе (удаление system-категорий запрещён).
    const list = await api.request<Array<CategoryRow & { isSystem?: boolean }>>('/catalog/categories');
    categories.value = list.map((c) => ({ ...c, isSystem: Boolean(c.isSystem) }));
  } catch (e) {
    error.value = 'Не удалось загрузить категории';
    console.error(e);
  } finally {
    categoriesLoading.value = false;
  }
};

const openCategoryCreate = () => {
  editingCategoryId.value = null;
  categoryForm.value = { nameRu: '', nameEn: '', slug: '' };
  showCategoryForm.value = true;
};
const openCategoryEdit = (c: CategoryRow) => {
  editingCategoryId.value = c.id;
  categoryForm.value = { nameRu: c.nameRu, nameEn: c.nameEn, slug: c.slug };
  showCategoryForm.value = true;
};
const saveCategory = async () => {
  categorySaving.value = true;
  error.value = null;
  try {
    const body: Record<string, unknown> = {
      nameRu: categoryForm.value.nameRu.trim() || undefined,
      nameEn: categoryForm.value.nameEn.trim() || undefined,
      slug: categoryForm.value.slug.trim() || undefined,
    };
    if (editingCategoryId.value != null) {
      await api.request(`/catalog/categories/${editingCategoryId.value}`, { method: 'PATCH', body });
    } else {
      await api.request('/catalog/categories', { method: 'POST', body });
    }
    showCategoryForm.value = false;
    okMsg.value = 'Категория сохранена';
    await Promise.all([loadCategories(), loadTypes()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить категорию';
  } finally {
    categorySaving.value = false;
  }
};
const deleteCategory = async (c: CategoryRow) => {
  if (!confirm(`Удалить категорию «${c.nameRu}»?`)) return;
  error.value = null;
  try {
    await api.request(`/catalog/categories/${c.id}`, { method: 'DELETE' });
    okMsg.value = 'Категория удалена';
    await Promise.all([loadCategories(), loadTypes()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось удалить категорию';
  }
};

// ── Тип ─────────────────────────────────────────────────────────────

const types = ref<TypeItem[]>([]);
const typesTotal = ref(0);
const typesLoading = ref(false);
const typesQ = ref('');
const typesCountrySlug = ref('');
const typesPage = ref(0);
const TYPES_PAGE_SIZE = 20;

let typesTimer: ReturnType<typeof setTimeout> | null = null;
const onTypesSearchInput = () => {
  if (typesTimer) clearTimeout(typesTimer);
  typesTimer = setTimeout(() => {
    typesPage.value = 0;
    void loadTypes();
  }, 350);
};

const loadTypes = async () => {
  typesLoading.value = true;
  try {
    const res = await api.request<{ items: TypeItem[]; total: number }>('/catalog/types', {
      params: {
        q: typesQ.value.trim() || undefined,
        country: typesCountrySlug.value || undefined,
        limit: TYPES_PAGE_SIZE,
        offset: typesPage.value * TYPES_PAGE_SIZE,
      },
    });
    types.value = res.items;
    typesTotal.value = res.total;
  } catch (e) {
    error.value = 'Не удалось загрузить типы';
    console.error(e);
  } finally {
    typesLoading.value = false;
  }
};

watch(typesCountrySlug, () => {
  typesPage.value = 0;
  void loadTypes();
});

const typesTotalPages = () => Math.max(1, Math.ceil(typesTotal.value / TYPES_PAGE_SIZE));
const goTypesPage = (p: number) => {
  if (p < 0 || p >= typesTotalPages()) return;
  typesPage.value = p;
  void loadTypes();
};

// Форма типа: выбор страны→периода + категории.
const showTypeForm = ref(false);
const editingTypeId = ref<number | null>(null);
const typeForm = ref({
  formCountrySlug: '',
  periodId: '' as string | number,
  typeCategoryId: '' as string | number,
  form: '',
  region: '',
  regionEn: '',
  rarity: '',
  referenceFileId: null as number | null,
  slug: '',
  descEn: '',
  descRu: '',
  yearFrom: '',
  yearTo: '',
});
const typeFormPeriods = ref<PeriodRow[]>([]);
const typeSaving = ref(false);
const typeUploading = ref(false);
const typeFileInput = ref<HTMLInputElement | null>(null);

// Дозагрузка карточки типа в модалке правки: attrsJsonb (безопасный merge
// описания EN — прочие ключи не теряем) + начальные значения для сравнения.
const typeAttrsRaw = ref<Record<string, unknown> | null>(null);
const typeInitialYears = ref<{ from: number | null; to: number | null }>({ from: null, to: null });
const typeInitialDescRu = ref('');

// Фото типа в модалке правки (задача A4): эталон из БД + URL источника из
// манифеста photo-availability.json (GET /catalog/types/:slug/photos).
interface TypePhotos {
  slug: string;
  sourceRef: string | null;
  referenceFileId: number | null;
  referenceUrl: string | null;
  manifestPhotoUrl: string | null;
}
const typePhotos = ref<TypePhotos | null>(null);
const typePhotosLoading = ref(false);

const loadTypePhotos = async (slug: string) => {
  typePhotos.value = null;
  typePhotosLoading.value = true;
  try {
    typePhotos.value = await api.request<TypePhotos>(`/catalog/types/${encodeURIComponent(slug)}/photos`);
  } catch {
    typePhotos.value = null; // без фото-секции модалка работает как раньше
  } finally {
    typePhotosLoading.value = false;
  }
};

/** attrsJsonb приходит объектом (PG jsonb) или строкой JSON (SQLite simple-json). */
function parseTypeAttrs(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/** Текущий attrsJsonb типа: если модалка ещё не дозагрузилась — добираем здесь. */
const ensureTypeAttrs = async (slug: string): Promise<Record<string, unknown>> => {
  if (typeAttrsRaw.value) return typeAttrsRaw.value;
  const detail = await api.request<{ type: { attrsJsonb: unknown } }>(
    `/catalog/types/${encodeURIComponent(slug)}`,
  );
  return parseTypeAttrs(detail.type.attrsJsonb);
};

watch(
  () => typeForm.value.formCountrySlug,
  async (slug) => {
    typeFormPeriods.value = [];
    typeForm.value.periodId = '';
    if (!slug) return;
    try {
      const detail = await api.request<{ periods: PeriodRow[] }>(
        `/catalog/countries/${encodeURIComponent(slug)}`,
      );
      typeFormPeriods.value = detail.periods ?? [];
    } catch {
      typeFormPeriods.value = [];
    }
  },
);

const openTypeCreate = () => {
  editingTypeId.value = null;
  typeForm.value = {
    formCountrySlug: typesCountrySlug.value || (countries.value[0]?.slug ?? ''),
    periodId: '',
    typeCategoryId: categories.value[0]?.id ?? '',
    form: 'rect',
    region: '',
    regionEn: '',
    rarity: '',
    referenceFileId: null,
    slug: '',
    descEn: '',
    descRu: '',
    yearFrom: '',
    yearTo: '',
  };
  typeAttrsRaw.value = null;
  typePhotos.value = null;
  showTypeForm.value = true;
};

const openTypeEdit = (t: TypeItem) => {
  editingTypeId.value = t.id;
  typeForm.value = {
    formCountrySlug: '',
    periodId: t.periodId,
    typeCategoryId: t.typeCategoryId,
    form: t.form ?? '',
    region: t.region ?? '',
    regionEn: '',
    rarity: t.rarity != null ? String(t.rarity) : '',
    referenceFileId: t.referenceFileId,
    slug: t.slug,
    descEn: '',
    descRu: '',
    // Годы берутся из периода в списочном ответе (в колонках типа их нет).
    yearFrom: t.period?.fromYear != null ? String(t.period.fromYear) : '',
    yearTo: t.period?.toYear != null ? String(t.period.toYear) : '',
  };
  typeAttrsRaw.value = null;
  typeInitialYears.value = { from: t.period?.fromYear ?? null, to: t.period?.toYear ?? null };
  typeInitialDescRu.value = '';
  showTypeForm.value = true;
  void loadTypeEditDetails(t);
  void loadTypePhotos(t.slug);
};

/** Дозагрузка модалки правки: regionEn + attrsJsonb.description (EN) и RU-перевод. */
const loadTypeEditDetails = async (t: TypeItem) => {
  try {
    const detail = await api.request<{ type: { regionEn: string | null; attrsJsonb: unknown } }>(
      `/catalog/types/${encodeURIComponent(t.slug)}`,
    );
    if (editingTypeId.value !== t.id) return; // модалку закрыли/переключили
    typeAttrsRaw.value = parseTypeAttrs(detail.type.attrsJsonb);
    typeForm.value.regionEn = detail.type.regionEn ?? '';
    const desc = typeAttrsRaw.value.description;
    typeForm.value.descEn = typeof desc === 'string' ? desc : '';
  } catch {
    /* без дозагрузки модалка работает; перед mergeattrs save доберёт attrs сам */
  }
  try {
    const tr = await api.request<{ translations: Record<string, string> }>('/i18n/content', {
      params: { entity: 'plate_type', lang: 'ru', ids: t.id },
    });
    if (editingTypeId.value !== t.id) return;
    const ru = tr.translations?.[`plate_type:${t.id}:description`] ?? '';
    typeForm.value.descRu = ru;
    typeInitialDescRu.value = ru;
  } catch {
    /* RU-описание можно ввести заново — PUT не сработает только при совпадении с неизвестным нам текущим */
  }
};

const saveType = async () => {
  typeSaving.value = true;
  error.value = null;
  try {
    const body: Record<string, unknown> = {};
    if (editingTypeId.value == null) {
      body.periodId = Number(typeForm.value.periodId);
      body.typeCategoryId = Number(typeForm.value.typeCategoryId);
    }
    if (typeForm.value.form) body.form = typeForm.value.form;
    if (typeForm.value.region.trim()) body.region = typeForm.value.region.trim();
    if (typeForm.value.regionEn.trim()) body.regionEn = typeForm.value.regionEn.trim();
    if (typeForm.value.rarity.trim() !== '') body.rarity = Number(typeForm.value.rarity);
    if (typeForm.value.referenceFileId != null) body.referenceFileId = typeForm.value.referenceFileId;
    if (typeForm.value.slug.trim()) body.slug = typeForm.value.slug.trim();

    const editing = editingTypeId.value;
    if (editing != null) {
      // Категория теперь меняется и при правке (UpdatePlateTypeDto её принимает).
      if (typeForm.value.typeCategoryId !== '') body.typeCategoryId = Number(typeForm.value.typeCategoryId);
      // Годы живут в периоде (общие для всех типов страны/периода) — меняем периодом.
      const yFrom = typeForm.value.yearFrom.trim() !== '' ? Number(typeForm.value.yearFrom) : null;
      const yTo = typeForm.value.yearTo.trim() !== '' ? Number(typeForm.value.yearTo) : null;
      if (yFrom !== typeInitialYears.value.from || yTo !== typeInitialYears.value.to) {
        await api.request(`/catalog/periods/${Number(typeForm.value.periodId)}`, {
          method: 'PATCH',
          body: { fromYear: yFrom, toYear: yTo },
        });
        typeInitialYears.value = { from: yFrom, to: yTo };
      }
      // Описание EN → attrsJsonb.description; merge с остальными ключами (не теряем).
      const enTrim = typeForm.value.descEn.trim();
      const slug = types.value.find((t) => t.id === editing)?.slug ?? '';
      if (slug && (enTrim || typeAttrsRaw.value?.description !== undefined)) {
        const attrs = { ...(await ensureTypeAttrs(slug)) };
        if (enTrim) attrs.description = enTrim;
        else delete attrs.description;
        body.attrsJsonb = attrs;
      }
      await api.request(`/catalog/types/${editing}`, { method: 'PATCH', body });
      // Описание RU → строка перевода lang=ru (source=manual): RU-локаль витрины
      // показывает только её (attrsJsonb.description — исходник EN, see plates/[slug]).
      const ruTrim = typeForm.value.descRu.trim();
      if (ruTrim && ruTrim !== typeInitialDescRu.value) {
        await api.request('/i18n/content', {
          method: 'PUT',
          body: { entity: 'plate_type', entityId: editing, field: 'description', lang: 'ru', value: ruTrim },
        });
      }
    } else {
      if (!body.periodId || !body.typeCategoryId) {
        error.value = 'Выберите период и категорию типа';
        typeSaving.value = false;
        return;
      }
      const enTrim = typeForm.value.descEn.trim();
      if (enTrim) body.attrsJsonb = { description: enTrim };
      const created = await api.request<{ id: number }>('/catalog/types', { method: 'POST', body });
      const ruTrim = typeForm.value.descRu.trim();
      if (ruTrim && created?.id) {
        await api.request('/i18n/content', {
          method: 'PUT',
          body: { entity: 'plate_type', entityId: created.id, field: 'description', lang: 'ru', value: ruTrim },
        });
      }
    }
    showTypeForm.value = false;
    okMsg.value = 'Тип сохранён';
    await loadTypes();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить тип';
  } finally {
    typeSaving.value = false;
  }
};

const deleteType = async (t: TypeItem) => {
  if (!confirm(`Удалить тип «${t.slug}»? Занятый экземплярами тип не удалить (409).`)) return;
  error.value = null;
  try {
    await api.request(`/catalog/types/${t.id}`, { method: 'DELETE' });
    okMsg.value = 'Тип удалён';
    await loadTypes();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось удалить тип';
  }
};

// Ручная редкость одного типа.
const setRarity = async (t: TypeItem) => {
  const input = prompt(`Ручная редкость 0–10 для «${t.slug}» (сейчас: ${t.rarity ?? 'не оценён'}):`, t.rarity != null ? String(t.rarity) : '8');
  if (input == null) return;
  const rarity = Number(input);
  if (!Number.isInteger(rarity) || rarity < 0 || rarity > 10) {
    error.value = 'Редкость — целое число 0–10';
    return;
  }
  error.value = null;
  try {
    await api.request(`/catalog/types/${t.id}/rarity`, { method: 'POST', body: { rarity } });
    okMsg.value = `Редкость типа #${t.id} = ${rarity} (rarity_manual)`;
    await loadTypes();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось поставить редкость';
  }
};

// Фото-эталон: upload → referenceFileId (в форме при создании; в строке — сразу PATCH).
const onReferencePicked = async (e: Event) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  typeUploading.value = true;
  error.value = null;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const up = await api.request<{ fileId: number }>('/files', { method: 'POST', body: fd });
    typeForm.value.referenceFileId = up.fileId;
    okMsg.value = `Фото загружено (file #${up.fileId}) — не забудьте сохранить тип`;
  } catch (err: any) {
    error.value = err?.data?.message || 'Не удалось загрузить фото (JPG/PNG/WEBP, до 10 МБ)';
  } finally {
    typeUploading.value = false;
  }
};

// ── Bulk-операции (задача 20) ───────────────────────────────────────

const bulkRarityText = ref('');
const bulkOverride = ref(true);
const bulkDeleting = ref(false);
const bulkResult = ref<string | null>(null);
const bulkError = ref<string | null>(null);

const parseBulkRarity = (): Array<{ id: number; rarity: number }> | null => {
  const lines = bulkRarityText.value.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const out: Array<{ id: number; rarity: number }> = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)\s*[:=,]\s*(\d+(?:[.,]\d+)?)$/);
    if (!m) {
      bulkError.value = `Строка «${line}» — одна пара на строку: «id:редкость» (разделитель : , = ; примеры: 42:8, 43:5)`;
      return null;
    }
    const id = Number(m[1]);
    const rarity = Number(m[2].replace(',', '.'));
    if (!Number.isInteger(id) || id < 1) {
      bulkError.value = `Некорректный id в строке «${line}»`;
      return null;
    }
    if (!Number.isInteger(rarity) || rarity < 0 || rarity > 10) {
      bulkError.value = `Редкость должна быть целым 0–10 в строке «${line}»`;
      return null;
    }
    out.push({ id, rarity });
  }
  if (out.length > 500) {
    bulkError.value = 'За раз — не более 500 типов';
    return null;
  }
  return out;
};

const runBulkRarity = async () => {
  bulkError.value = null;
  bulkResult.value = null;
  const items = parseBulkRarity();
  if (!items) return;
  bulkDeleting.value = true;
  try {
    const res = await api.request<{ updated: number; notFound: number[] }>('/catalog/types/rarity/bulk', {
      method: 'POST',
      body: { items, override: bulkOverride.value },
    });
    bulkResult.value = `Готово: обновлено ${res.updated}${res.notFound.length ? `, не найдено: ${res.notFound.join(', ')}` : ''}`;
    await loadTypes();
  } catch (e: any) {
    const data = e?.data;
    if (data?.problems) {
      bulkError.value = `Батч отклонён целиком: ${data.problems.map((p: { index: number; id: number; issue: string }) => `[#${p.index} id=${p.id}: ${p.issue}]`).join(' ')}`;
    } else {
      bulkError.value = data?.message || 'Ошибка bulk-редкости';
    }
  } finally {
    bulkDeleting.value = false;
  }
};

const bulkDeleteIds = ref('');
const runBulkDelete = async () => {
  bulkError.value = null;
  bulkResult.value = null;
  const ids = bulkDeleteIds.value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
  if (!ids.length || ids.some((id) => !Number.isInteger(id) || id < 1)) {
    bulkError.value = 'Укажите id через пробел/запятую (целые ≥ 1)';
    return;
  }
  if (ids.length > 500) {
    bulkError.value = 'За раз — не более 500 id';
    return;
  }
  if (!confirm(`Удалить ${ids.length} типов? Занятые экземплярами вернутся списком blocked (409), свободные удалятся.`)) return;
  bulkDeleting.value = true;
  try {
    const res = await api.request<{ deleted: number; notFound: number[] }>('/catalog/types/bulk', {
      method: 'DELETE',
      body: { ids: [...new Set(ids)] },
    });
    bulkResult.value = `Удалено ${res.deleted}${res.notFound.length ? `, не найдено: ${res.notFound.join(', ')}` : ''}`;
    bulkDeleteIds.value = '';
    await loadTypes();
  } catch (e: any) {
    const data = e?.data;
    if (data?.blocked) {
      bulkError.value = `Занятыми экземплярами (не удалены): ${JSON.stringify(data.blocked)}; удалено ${data.deleted ?? 0}`;
    } else {
      bulkError.value = data?.message || 'Ошибка bulk-удаления';
    }
  } finally {
    bulkDeleting.value = false;
  }
};

// ── Загрузка всех вкладок ───────────────────────────────────────────

onMounted(() => {
  void loadCountries();
  void loadCategories();
  void loadTypes();
});
</script>

<template>
  <div>
    <h1 class="mb-4 text-2xl font-semibold text-slate-950 dark:text-white">
      Каталог
    </h1>

    <!-- Вкладки -->
    <div class="mb-4 flex flex-wrap gap-2">
      <button
        v-for="t in TABS"
        :key="t.key"
        class="rounded-xl px-4 py-2 text-sm font-medium transition"
        :class="tab === t.key
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'"
        @click="tab = t.key"
      >
        {{ t.label }}
      </button>
    </div>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>
    <div
      v-if="okMsg"
      class="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      {{ okMsg }}
    </div>

    <!-- ═══════════ СТРАНЫ ═══════════ -->
    <section v-if="tab === 'countries'">
      <div class="mb-3">
        <button
          class="inline-flex items-center rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          @click="openCountryCreate"
        >
          + Добавить страну
        </button>
      </div>

      <div
        v-if="showCountryForm"
        class="mb-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h3 class="mb-3 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          {{ editingCountryId != null ? 'Правка страны' : 'Новая страна' }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название RU</label>
            <input
              v-model="countryForm.nameRu"
              type="text"
              maxlength="200"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название EN</label>
            <input
              v-model="countryForm.nameEn"
              type="text"
              maxlength="200"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Код ISO-2</label>
            <input
              v-model="countryForm.code"
              type="text"
              maxlength="2"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm uppercase dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Континент</label>
            <input
              v-model="countryForm.continent"
              type="text"
              maxlength="16"
              placeholder="eu/am/as/af/oc/general"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Статус</label>
            <select
              v-model="countryForm.status"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="current">
                current
              </option>
              <option value="former">
                former
              </option>
              <option value="territory">
                territory
              </option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Sort</label>
            <input
              v-model="countryForm.sort"
              type="number"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
        </div>
        <div class="mt-4 flex gap-2">
          <button
            class="rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="countrySaving"
            @click="saveCountry"
          >
            {{ countrySaving ? 'Сохранение…' : 'Сохранить' }}
          </button>
          <button
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="showCountryForm = false"
          >
            Отмена
          </button>
        </div>
      </div>

      <div
        v-if="countriesLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[720px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                Название
              </th><th class="px-4 py-3">
                Slug
              </th><th class="px-4 py-3">
                Код
              </th><th class="px-4 py-3">
                Континент
              </th><th class="px-4 py-3">
                Статус
              </th><th class="px-4 py-3">
                Типов
              </th><th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="c in countries"
              :key="c.id"
            >
              <td class="px-4 py-3 font-medium text-slate-900 dark:text-white">
                {{ c.nameRu || c.nameEn || c.slug }}
              </td>
              <td class="px-4 py-3 font-mono text-xs text-slate-500">
                {{ c.slug }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ c.code || '—' }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ c.continent || '—' }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ c.status || '—' }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ c.typesCount }}
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-right">
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="openCountryEdit(c)"
                >
                  Правка
                </button>
                <button
                  class="text-sm text-red-600 hover:underline dark:text-red-300"
                  @click="deleteCountry(c)"
                >
                  Удалить
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- ═══════════ ПЕРИОДЫ ═══════════ -->
    <section v-if="tab === 'periods'">
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <select
          v-model="periodCountrySlug"
          class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="">
            — выберите страну —
          </option>
          <option
            v-for="c in countries"
            :key="c.slug"
            :value="c.slug"
          >
            {{ c.nameRu || c.slug }}
          </option>
        </select>
        <button
          v-if="periodCountrySlug"
          class="inline-flex items-center rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          @click="openPeriodCreate"
        >
          + Период
        </button>
      </div>

      <div
        v-if="showPeriodForm && periodCountrySlug"
        class="mb-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h3 class="mb-3 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          {{ editingPeriodId != null ? 'Правка периода' : 'Новый период' }} (страна: {{ currentPeriodCountry?.nameRu || periodCountrySlug }})
        </h3>
        <div class="grid gap-3 sm:grid-cols-4">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">От года</label>
            <input
              v-model="periodForm.fromYear"
              type="number"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">До года</label>
            <input
              v-model="periodForm.toYear"
              type="number"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название RU</label>
            <input
              v-model="periodForm.titleRu"
              type="text"
              maxlength="200"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название EN</label>
            <input
              v-model="periodForm.titleEn"
              type="text"
              maxlength="200"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
        </div>
        <div class="mt-4 flex gap-2">
          <button
            class="rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="periodSaving"
            @click="savePeriod"
          >
            {{ periodSaving ? 'Сохранение…' : 'Сохранить' }}
          </button>
          <button
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="showPeriodForm = false"
          >
            Отмена
          </button>
        </div>
      </div>

      <div
        v-if="!periodCountrySlug"
        class="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700"
      >
        Выберите страну, чтобы увидеть её периоды.
      </div>
      <div
        v-else-if="periodsLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[560px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                ID
              </th><th class="px-4 py-3">
                Годы
              </th><th class="px-4 py-3">
                Название RU
              </th><th class="px-4 py-3">
                Название EN
              </th><th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="p in periods"
              :key="p.id"
            >
              <td class="px-4 py-3 font-mono text-xs text-slate-500">
                #{{ p.id }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-300">
                {{ p.fromYear ?? '?' }}–{{ p.toYear ?? '?' }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-300">
                {{ p.titleRu || '—' }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ p.titleEn || '—' }}
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-right">
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="openPeriodEdit(p)"
                >
                  Правка
                </button>
                <button
                  class="text-sm text-red-600 hover:underline dark:text-red-300"
                  @click="deletePeriod(p)"
                >
                  Удалить
                </button>
              </td>
            </tr>
            <tr v-if="!periods.length">
              <td
                colspan="5"
                class="px-4 py-6 text-center text-slate-500"
              >
                Периодов нет.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- ═══════════ ТИПЫ ═══════════ -->
    <section v-if="tab === 'types'">
      <!-- Фильтры списка -->
      <div class="mb-3 flex flex-wrap items-center gap-2">
        <input
          v-model="typesQ"
          type="text"
          placeholder="Поиск: slug или регион…"
          class="w-56 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          @input="onTypesSearchInput"
        >
        <select
          v-model="typesCountrySlug"
          class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="">
            Все страны
          </option>
          <option
            v-for="c in countries"
            :key="c.slug"
            :value="c.slug"
          >
            {{ c.nameRu || c.slug }}
          </option>
        </select>
        <button
          class="inline-flex items-center rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          @click="openTypeCreate"
        >
          + Добавить тип
        </button>
      </div>

      <!-- Bulk-панели (задача 20) -->
      <div class="mb-4 grid gap-3 lg:grid-cols-2">
        <div class="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 class="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            Bulk-редкость (пачкой, до 500)
          </h3>
          <p class="mb-2 text-xs text-slate-500">
            Одна пара на строку: «id:редкость» (разделитель — двоеточие, = или запятая).
            Примеры: 42:8 и 43:5.
          </p>
          <textarea
            v-model="bulkRarityText"
            rows="3"
            placeholder="42:8&#10;43:5"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <label class="mt-2 flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              v-model="bulkOverride"
              type="checkbox"
              class="h-4 w-4 rounded border-slate-300"
            >
            override=true (rarity + флаг manual); выключено — только снять флаг manual
          </label>
          <button
            class="mt-2 rounded-xl bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="bulkDeleting"
            @click="runBulkRarity"
          >
            Применить
          </button>
        </div>
        <div class="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 class="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            Bulk-удаление (до 500)
          </h3>
          <p class="mb-2 text-xs text-slate-500">
            Id через пробел/запятую. Занятые экземплярами → 409 blocked (списком), свободные удалятся.
          </p>
          <textarea
            v-model="bulkDeleteIds"
            rows="3"
            placeholder="42, 43 44"
            class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <button
            class="mt-2 rounded-xl border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/50 dark:bg-slate-900 dark:text-red-300"
            :disabled="bulkDeleting"
            @click="runBulkDelete"
          >
            Удалить
          </button>
        </div>
      </div>
      <div
        v-if="bulkError"
        class="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        {{ bulkError }}
      </div>
      <div
        v-if="bulkResult"
        class="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
      >
        {{ bulkResult }}
      </div>

      <!-- Форма типа -->
      <div
        v-if="showTypeForm"
        class="mb-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h3 class="mb-3 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          {{ editingTypeId != null ? `Правка типа #${editingTypeId}` : 'Новый тип' }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-3">
          <template v-if="editingTypeId == null">
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-500">Страна</label>
              <select
                v-model="typeForm.formCountrySlug"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="">
                  —
                </option>
                <option
                  v-for="c in countries"
                  :key="c.slug"
                  :value="c.slug"
                >
                  {{ c.nameRu || c.slug }}
                </option>
              </select>
            </div>
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-500">Период</label>
              <select
                v-model="typeForm.periodId"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="">
                  —
                </option>
                <option
                  v-for="p in typeFormPeriods"
                  :key="p.id"
                  :value="p.id"
                >
                  {{ p.titleRu || `${p.fromYear ?? '?'}–${p.toYear ?? '?'}` }} (#{{ p.id }})
                </option>
              </select>
            </div>
          </template>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Категория</label>
            <select
              v-model="typeForm.typeCategoryId"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">
                —
              </option>
              <option
                v-for="c in categories"
                :key="c.id"
                :value="c.id"
              >
                {{ c.nameRu }} (#{{ c.id }})
              </option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Форма</label>
            <select
              v-model="typeForm.form"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">
                —
              </option>
              <option value="rect">
                rect
              </option>
              <option value="square">
                square
              </option>
              <option value="other">
                other
              </option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Регион</label>
            <input
              v-model="typeForm.region"
              type="text"
              maxlength="100"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Регион EN</label>
            <input
              v-model="typeForm.regionEn"
              type="text"
              maxlength="128"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <template v-if="editingTypeId != null">
            <div title="Годы общие для всех типов периода; пусто — очистить (null)">
              <label class="mb-1 block text-xs font-medium text-slate-500">Годы периода: от</label>
              <input
                v-model="typeForm.yearFrom"
                type="number"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
            </div>
            <div title="Годы общие для всех типов периода; пусто — очистить (null)">
              <label class="mb-1 block text-xs font-medium text-slate-500">Годы периода: до</label>
              <input
                v-model="typeForm.yearTo"
                type="number"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
            </div>
          </template>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Редкость 0–10 (необязательно)</label>
            <input
              v-model="typeForm.rarity"
              type="number"
              min="0"
              max="10"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Slug (необязательно)</label>
            <input
              v-model="typeForm.slug"
              type="text"
              maxlength="191"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div class="sm:col-span-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-500">
                Описание EN (attrsJsonb.description — исходник каталога)
              </label>
              <textarea
                v-model="typeForm.descEn"
                rows="3"
                maxlength="2000"
                placeholder="Английское описание типа…"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label class="mb-1 block text-xs font-medium text-slate-500">
                Описание RU (перевод lang=ru, source=manual)
              </label>
              <textarea
                v-model="typeForm.descRu"
                rows="3"
                maxlength="2000"
                placeholder="Русское описание типа…"
                class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>
          <div class="sm:col-span-3">
            <label class="mb-1 block text-xs font-medium text-slate-500">Фото-эталон</label>
            <div class="flex items-center gap-3">
              <span
                v-if="typeForm.referenceFileId != null"
                class="text-sm text-slate-600 dark:text-slate-300"
              >файл #{{ typeForm.referenceFileId }}</span>
              <button
                class="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                :disabled="typeUploading"
                @click="typeFileInput?.click()"
              >
                {{ typeUploading ? 'Загрузка…' : 'Загрузить фото' }}
              </button>
              <input
                ref="typeFileInput"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                class="hidden"
                @change="onReferencePicked"
              >
            </div>
          </div>
          <!-- Задача A4: все известные фото типа (эталон БД + манифест источника). -->
          <div
            v-if="editingTypeId != null"
            class="sm:col-span-3"
          >
            <label class="mb-1 block text-xs font-medium text-slate-500">Фото (известные ссылки)</label>
            <div
              v-if="typePhotosLoading"
              class="text-sm text-slate-400"
            >
              Загрузка…
            </div>
            <template v-else-if="typePhotos && (typePhotos.referenceUrl || typePhotos.manifestPhotoUrl)">
              <ul class="space-y-2">
                <li
                  v-if="typePhotos.referenceUrl"
                  class="flex items-center gap-3"
                >
                  <img
                    :src="typePhotos.referenceUrl"
                    alt="Эталон типа"
                    class="h-12 w-16 shrink-0 rounded object-cover"
                    loading="lazy"
                  >
                  <a
                    :href="typePhotos.referenceUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="truncate font-mono text-xs text-brand-700 hover:underline dark:text-brand-300"
                  >{{ typePhotos.referenceUrl }}</a>
                  <span class="shrink-0 text-[10px] text-slate-400 uppercase">эталон · БД</span>
                </li>
                <li
                  v-if="typePhotos.manifestPhotoUrl"
                  class="flex items-center gap-3"
                >
                  <a
                    :href="typePhotos.manifestPhotoUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="truncate font-mono text-xs text-brand-700 hover:underline dark:text-brand-300"
                  >{{ typePhotos.manifestPhotoUrl }}</a>
                  <span class="shrink-0 text-[10px] text-slate-400 uppercase">источник WLP</span>
                </li>
              </ul>
              <p
                v-if="typePhotos.manifestPhotoUrl && typeForm.referenceFileId == null"
                class="mt-2 text-xs text-amber-600 dark:text-amber-400"
              >
                Внешний URL пока не привязывается как эталон (загрузка фото в хранилище — задача 21 после MinIO): загрузите файл кнопкой выше.
              </p>
            </template>
            <p
              v-else
              class="text-sm text-slate-400"
            >
              Известных фото нет.
            </p>
          </div>
        </div>
        <div class="mt-4 flex gap-2">
          <button
            class="rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="typeSaving"
            @click="saveType"
          >
            {{ typeSaving ? 'Сохранение…' : 'Сохранить' }}
          </button>
          <button
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="showTypeForm = false"
          >
            Отмена
          </button>
        </div>
      </div>

      <!-- Список типов -->
      <div
        v-if="typesLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[820px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                Эталон
              </th><th class="px-4 py-3">
                Slug
              </th><th class="px-4 py-3">
                Категория
              </th><th class="px-4 py-3">
                Регион
              </th><th class="px-4 py-3">
                Редкость
              </th><th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="t in types"
              :key="t.id"
            >
              <td class="px-4 py-3">
                <img
                  v-if="t.referenceFileId != null"
                  :src="`/api/catalog/types/${encodeURIComponent(t.slug)}/reference`"
                  alt="Эталон"
                  class="h-10 w-14 rounded object-cover"
                  loading="lazy"
                >
                <span
                  v-else
                  class="text-xs text-slate-300 dark:text-slate-600"
                >—</span>
              </td>
              <td class="px-4 py-3">
                <NuxtLink
                  :to="`/plates/${encodeURIComponent(t.slug)}`"
                  class="font-mono text-xs text-brand-700 hover:underline dark:text-brand-300"
                >{{ t.slug }}</NuxtLink>
              </td>
              <td class="px-4 py-3 text-slate-600 dark:text-slate-300">
                {{ t.category?.nameRu || '—' }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ t.region || '—' }}
              </td>
              <td class="px-4 py-3">
                <span
                  v-if="t.rarity == null"
                  class="text-xs text-slate-400"
                >не оценён</span>
                <span
                  v-else
                  class="font-medium text-slate-800 dark:text-slate-200"
                >
                  {{ t.rarity }}/10<span
                    v-if="t.rarityManual"
                    class="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
                  >manual</span>
                </span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-right">
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="openTypeEdit(t)"
                >
                  Правка
                </button>
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="setRarity(t)"
                >
                  Редкость
                </button>
                <button
                  class="text-sm text-red-600 hover:underline dark:text-red-300"
                  @click="deleteType(t)"
                >
                  Удалить
                </button>
              </td>
            </tr>
            <tr v-if="!types.length">
              <td
                colspan="6"
                class="px-4 py-6 text-center text-slate-500"
              >
                Типов нет.
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div
        v-if="typesTotal > TYPES_PAGE_SIZE"
        class="mt-3 flex items-center justify-between text-sm text-slate-500"
      >
        <button
          class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
          :disabled="typesPage === 0"
          @click="goTypesPage(typesPage - 1)"
        >
          ← Новее
        </button>
        <span>Стр. {{ typesPage + 1 }} из {{ typesTotalPages() }} (всего {{ typesTotal }})</span>
        <button
          class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
          :disabled="typesPage + 1 >= typesTotalPages()"
          @click="goTypesPage(typesPage + 1)"
        >
          Старше →
        </button>
      </div>
    </section>

    <!-- ═══════════ КАТЕГОРИИ ═══════════ -->
    <section v-if="tab === 'categories'">
      <div class="mb-3">
        <button
          class="inline-flex items-center rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          @click="openCategoryCreate"
        >
          + Добавить категорию
        </button>
      </div>

      <div
        v-if="showCategoryForm"
        class="mb-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h3 class="mb-3 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          {{ editingCategoryId != null ? 'Правка категории' : 'Новая категория' }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название RU</label>
            <input
              v-model="categoryForm.nameRu"
              type="text"
              maxlength="128"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Название EN</label>
            <input
              v-model="categoryForm.nameEn"
              type="text"
              maxlength="128"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-500">Slug (необязательно)</label>
            <input
              v-model="categoryForm.slug"
              type="text"
              maxlength="128"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
        </div>
        <div class="mt-4 flex gap-2">
          <button
            class="rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="categorySaving"
            @click="saveCategory"
          >
            {{ categorySaving ? 'Сохранение…' : 'Сохранить' }}
          </button>
          <button
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="showCategoryForm = false"
          >
            Отмена
          </button>
        </div>
      </div>

      <div
        v-if="categoriesLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[560px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                ID
              </th><th class="px-4 py-3">
                Slug
              </th><th class="px-4 py-3">
                RU
              </th><th class="px-4 py-3">
                EN
              </th><th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="c in categories"
              :key="c.id"
            >
              <td class="px-4 py-3 font-mono text-xs text-slate-500">
                #{{ c.id }}
              </td>
              <td class="px-4 py-3 font-mono text-xs text-slate-500">
                {{ c.slug }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-300">
                {{ c.nameRu }}
              </td>
              <td class="px-4 py-3 text-slate-500">
                {{ c.nameEn }}
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-right">
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="openCategoryEdit(c)"
                >
                  Правка
                </button>
                <button
                  class="text-sm text-red-600 hover:underline dark:text-red-300"
                  @click="deleteCategory(c)"
                >
                  Удалить
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>