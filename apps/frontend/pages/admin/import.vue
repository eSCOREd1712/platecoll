<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/import — импорт каталога (задача 12, API задачи 04):
 * источники (GET/POST/PATCH/DELETE /api/import/sources) + джобы
 * (POST /api/import/jobs → 202, поллинг GET /import/jobs/:id до done/failed).
 * «Проверить ресурс» = mode=dry_run (отчёт без записи), «Импортировать» = apply.
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

interface ImportSource {
  id: number;
  name: string;
  url: string;
  adapter: 'worldlicenseplates' | 'francoplaque' | 'avtonomer' | 'fixture';
  enabled: boolean;
  lastCheckAt: string | null;
  lastImportAt: string | null;
  notes: string | null;
}
interface ImportJob {
  id: number;
  sourceId: number;
  mode: 'dry_run' | 'apply';
  status: 'queued' | 'running' | 'done' | 'failed';
  paramsJsonb: Record<string, unknown> | null;
  statsJsonb: Record<string, unknown> | null;
  createdBy: number | null;
  createdAt: string;
  finishedAt: string | null;
}

const ADAPTERS = ['worldlicenseplates', 'francoplaque', 'avtonomer', 'fixture'] as const;

const api = useApi();

// ── Источники ───────────────────────────────────────────────────────

const sources = ref<ImportSource[]>([]);
const sourcesLoading = ref(true);
const error = ref<string | null>(null);

const showSourceForm = ref(false);
const editingSourceId = ref<number | null>(null);
const sourceForm = ref({ name: '', url: '', adapter: 'worldlicenseplates' as string, enabled: true, notes: '' });
const sourceSaving = ref(false);
const sourceFormError = ref<string | null>(null);

const loadSources = async () => {
  sourcesLoading.value = true;
  try {
    sources.value = await api.request<ImportSource[]>('/import/sources');
  } catch (e) {
    error.value = 'Не удалось загрузить источники';
    console.error(e);
  } finally {
    sourcesLoading.value = false;
  }
};

onMounted(loadSources);

const openSourceCreate = () => {
  editingSourceId.value = null;
  sourceForm.value = { name: '', url: '', adapter: 'worldlicenseplates', enabled: true, notes: '' };
  sourceFormError.value = null;
  showSourceForm.value = true;
};

const openSourceEdit = (s: ImportSource) => {
  editingSourceId.value = s.id;
  sourceForm.value = { name: s.name, url: s.url, adapter: s.adapter, enabled: s.enabled, notes: s.notes ?? '' };
  sourceFormError.value = null;
  showSourceForm.value = true;
};

const closeSourceForm = () => {
  showSourceForm.value = false;
  editingSourceId.value = null;
  sourceFormError.value = null;
};

const saveSource = async () => {
  sourceSaving.value = true;
  sourceFormError.value = null;
  try {
    const body = {
      name: sourceForm.value.name.trim(),
      url: sourceForm.value.url.trim(),
      adapter: sourceForm.value.adapter,
      enabled: sourceForm.value.enabled,
      notes: sourceForm.value.notes.trim() || undefined,
    };
    if (editingSourceId.value != null) {
      await api.request(`/import/sources/${editingSourceId.value}`, { method: 'PATCH', body });
    } else {
      await api.request('/import/sources', { method: 'POST', body });
    }
    closeSourceForm();
    await loadSources();
  } catch (e: any) {
    sourceFormError.value = e?.data?.message || 'Не удалось сохранить источник';
  } finally {
    sourceSaving.value = false;
  }
};

const toggleSource = async (s: ImportSource) => {
  error.value = null;
  try {
    await api.request(`/import/sources/${s.id}`, {
      method: 'PATCH',
      body: { enabled: !s.enabled },
    });
    await loadSources();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось переключить источник';
  }
};

const deleteSource = async (s: ImportSource) => {
  if (!confirm(`Удалить источник «${s.name}»? На нём висят джобы этого прогона — удаление может быть отклонено FK.`)) return;
  error.value = null;
  try {
    await api.request(`/import/sources/${s.id}`, { method: 'DELETE' });
    await Promise.all([loadSources(), loadJobs()]);
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось удалить источник';
  }
};

// ── Джобы ───────────────────────────────────────────────────────────

const jobs = ref<ImportJob[]>([]);
const jobsLoading = ref(true);

const jobSourceId = ref<number | ''>('');
const jobScope = ref('');
const runningJob = ref<ImportJob | null>(null);
const pollTimer = ref<ReturnType<typeof setInterval> | null>(null);
const jobError = ref<string | null>(null);

const loadJobs = async () => {
  jobsLoading.value = true;
  try {
    jobs.value = await api.request<ImportJob[]>('/import/jobs', { params: { limit: 20 } });
  } catch (e) {
    jobError.value = 'Не удалось загрузить список джоб';
    console.error(e);
  } finally {
    jobsLoading.value = false;
  }
};

onMounted(loadJobs);

const stopPolling = () => {
  if (pollTimer.value) {
    clearInterval(pollTimer.value);
    pollTimer.value = null;
  }
};

onUnmounted(stopPolling);

const runJob = async (mode: 'dry_run' | 'apply') => {
  jobError.value = null;
  if (jobSourceId.value === '') {
    jobError.value = 'Выберите источник';
    return;
  }
  const source = sources.value.find((s) => s.id === Number(jobSourceId.value));
  if (source && !source.enabled) {
    jobError.value = 'Источник выключен — включите его (запуск запрещён, 400)';
    return;
  }
  try {
    const body: Record<string, unknown> = {
      source_id: Number(jobSourceId.value),
      mode,
    };
    if (jobScope.value.trim()) body.scope = jobScope.value.trim();
    const job = await api.request<ImportJob>('/import/jobs', { method: 'POST', body });
    // 202 Accepted — выполнение асинхронное; поллим статус.
    runningJob.value = job;
    stopPolling();
    pollTimer.value = setInterval(async () => {
      try {
        const fresh = await api.request<ImportJob>(`/import/jobs/${job.id}`);
        runningJob.value = fresh;
        if (fresh.status === 'done' || fresh.status === 'failed') {
          stopPolling();
          await loadJobs();
          await loadSources(); // last_check_at / last_import_at обновились
        }
      } catch (e) {
        stopPolling();
        jobError.value = 'Потеря связи со статусом джобы';
        console.error(e);
      }
    }, 1500);
    await loadJobs();
  } catch (e: any) {
    jobError.value = e?.data?.message || 'Не удалось запустить джобу';
  }
};

const selectJob = (job: ImportJob) => {
  runningJob.value = job;
  jobError.value = null;
};

const statsOf = (job: ImportJob): Record<string, unknown> => job.statsJsonb ?? {};

const statNum = (job: ImportJob, key: string): number | null => {
  const v = statsOf(job)[key];
  return typeof v === 'number' ? v : null;
};

const errorsOf = (job: ImportJob): string[] => {
  const v = statsOf(job).errors;
  return Array.isArray(v) ? (v as string[]) : [];
};

const notesOf = (job: ImportJob): string[] => {
  const v = statsOf(job).notes;
  return Array.isArray(v) ? (v as string[]) : [];
};

const formatDate = (iso: string | null): string => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ru-RU');
  } catch {
    return iso;
  }
};
</script>

<template>
  <div>
    <h1 class="mb-6 text-2xl font-semibold text-slate-950 dark:text-white">
      Импорт
    </h1>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <!-- Источники -->
    <section class="mb-8">
      <div class="mb-3 flex items-center justify-between gap-3">
        <h2 class="text-lg font-semibold text-slate-900 dark:text-white">
          Источники
        </h2>
        <button
          class="inline-flex items-center rounded-xl bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
          @click="openSourceCreate"
        >
          + Добавить источник
        </button>
      </div>

      <div
        v-if="showSourceForm"
        class="mb-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h3 class="mb-3 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          {{ editingSourceId != null ? 'Правка источника' : 'Новый источник' }}
        </h3>
        <div class="grid gap-3 sm:grid-cols-2">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Название</label>
            <input
              v-model="sourceForm.name"
              type="text"
              maxlength="256"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Адаптер</label>
            <select
              v-model="sourceForm.adapter"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option
                v-for="a in ADAPTERS"
                :key="a"
                :value="a"
              >
                {{ a }}
              </option>
            </select>
          </div>
          <div class="sm:col-span-2">
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">URL (http/https; для fixture — file:// или путь)</label>
            <input
              v-model="sourceForm.url"
              type="text"
              maxlength="512"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <div class="sm:col-span-2">
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Заметки</label>
            <input
              v-model="sourceForm.notes"
              type="text"
              maxlength="2000"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
          <label class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <input
              v-model="sourceForm.enabled"
              type="checkbox"
              class="h-4 w-4 rounded border-slate-300"
            >
            Включён
          </label>
        </div>
        <div
          v-if="sourceFormError"
          class="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
        >
          {{ sourceFormError }}
        </div>
        <div class="mt-4 flex gap-2">
          <button
            class="inline-flex items-center rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="sourceSaving"
            @click="saveSource"
          >
            {{ sourceSaving ? 'Сохранение…' : 'Сохранить' }}
          </button>
          <button
            class="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            @click="closeSourceForm"
          >
            Отмена
          </button>
        </div>
      </div>

      <div
        v-if="sourcesLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <p
        v-else-if="!sources.length"
        class="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        Источников нет. Добавьте worldlicenseplates (боевой) или fixture (локальный HTML для проверки).
      </p>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[760px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                Название
              </th>
              <th class="px-4 py-3">
                Адаптер
              </th>
              <th class="px-4 py-3">
                URL
              </th>
              <th class="px-4 py-3">
                Проверка / импорт
              </th>
              <th class="px-4 py-3">
                Статус
              </th>
              <th class="px-4 py-3" />
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="s in sources"
              :key="s.id"
            >
              <td class="px-4 py-3 font-medium text-slate-900 dark:text-white">
                {{ s.name }}
              </td>
              <td class="px-4 py-3">
                <code class="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800">{{ s.adapter }}</code>
              </td>
              <td class="max-w-64 px-4 py-3">
                <span
                  class="block truncate text-xs text-slate-700 dark:text-slate-300"
                  :title="s.url"
                >{{ s.url }}</span>
              </td>
              <td class="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                <div>Проверка: {{ formatDate(s.lastCheckAt) }}</div>
                <div>Импорт: {{ formatDate(s.lastImportAt) }}</div>
              </td>
              <td class="px-4 py-3">
                <span
                  class="rounded-lg px-2 py-0.5 text-xs font-medium"
                  :class="s.enabled
                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'"
                >
                  {{ s.enabled ? 'Включён' : 'Выключен' }}
                </span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap text-right">
                <button
                  class="mr-2 text-sm text-brand-700 hover:underline dark:text-brand-300"
                  @click="toggleSource(s)"
                >
                  {{ s.enabled ? 'Выключить' : 'Включить' }}
                </button>
                <button
                  class="mr-2 text-sm text-slate-600 hover:underline dark:text-slate-300"
                  @click="openSourceEdit(s)"
                >
                  Правка
                </button>
                <button
                  class="text-sm text-red-600 hover:underline dark:text-red-300"
                  @click="deleteSource(s)"
                >
                  Удалить
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- Запуск джобы -->
    <section class="mb-8">
      <h2 class="mb-3 text-lg font-semibold text-slate-900 dark:text-white">
        Запуск
      </h2>
      <div class="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Источник</label>
            <select
              v-model="jobSourceId"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="">
                — выберите —
              </option>
              <option
                v-for="s in sources"
                :key="s.id"
                :value="s.id"
              >
                {{ s.name }}{{ s.enabled ? '' : ' (выключен)' }}
              </option>
            </select>
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Scope (необязательно: код континента/страницы)</label>
            <input
              v-model="jobScope"
              type="text"
              maxlength="64"
              placeholder="all"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
        </div>
        <div
          v-if="jobError"
          class="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
        >
          {{ jobError }}
        </div>
        <div class="mt-4 flex flex-wrap gap-2">
          <button
            class="inline-flex items-center rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            :disabled="!!pollTimer"
            @click="runJob('dry_run')"
          >
            Проверить ресурс (dry-run)
          </button>
          <button
            class="inline-flex items-center rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            :disabled="!!pollTimer"
            @click="runJob('apply')"
          >
            Импортировать (apply)
          </button>
          <span
            v-if="pollTimer"
            class="self-center text-sm text-slate-500"
          >
            Джоба выполняется… обновляется каждые 1.5с
          </span>
        </div>
      </div>
    </section>

    <!-- Отчёт по джобе -->
    <section
      v-if="runningJob"
      class="mb-8"
    >
      <h2 class="mb-3 text-lg font-semibold text-slate-900 dark:text-white">
        Отчёт джобы #{{ runningJob.id }}
      </h2>
      <div class="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div class="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span
            class="rounded-lg px-2 py-0.5 text-xs font-semibold"
            :class="{
              'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300': runningJob.status === 'done',
              'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300': runningJob.status === 'failed',
              'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300': runningJob.status === 'queued' || runningJob.status === 'running',
            }"
          >
            {{ runningJob.status }}
          </span>
          <code class="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800">{{ runningJob.mode }}</code>
          <span class="text-slate-500">создана {{ formatDate(runningJob.createdAt) }}</span>
          <span
            v-if="runningJob.finishedAt"
            class="text-slate-500"
          >завершена {{ formatDate(runningJob.finishedAt) }}</span>
        </div>

        <dl
          v-if="runningJob.status === 'done' || runningJob.status === 'failed'"
          class="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4"
        >
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              Страниц получено
            </dt>
            <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
              {{ statNum(runningJob, 'pagesFetched') ?? '—' }}
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              Стран / типов
            </dt>
            <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
              {{ statNum(runningJob, 'countries') ?? '—' }} / {{ statNum(runningJob, 'typesTotal') ?? '—' }}
            </dd>
          </div>
          <template v-if="runningJob.mode === 'dry_run'">
            <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <dt class="text-xs text-slate-700 dark:text-slate-300">
                Новых / существующих
              </dt>
              <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
                {{ statNum(runningJob, 'newRecords') ?? '—' }} / {{ statNum(runningJob, 'existingRecords') ?? '—' }}
              </dd>
            </div>
            <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <dt class="text-xs text-slate-700 dark:text-slate-300">
                Фото найдено
              </dt>
              <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
                {{ statNum(runningJob, 'photosFound') ?? '—' }}
              </dd>
            </div>
          </template>
          <template v-else>
            <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <dt class="text-xs text-slate-700 dark:text-slate-300">
                Создано / обновлено
              </dt>
              <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
                {{ statNum(runningJob, 'created') ?? '—' }} / {{ statNum(runningJob, 'updated') ?? '—' }}
              </dd>
            </div>
            <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <dt class="text-xs text-slate-700 dark:text-slate-300">
                Без изменений
              </dt>
              <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
                {{ statNum(runningJob, 'unchanged') ?? '—' }}
              </dd>
            </div>
            <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
              <dt class="text-xs text-slate-700 dark:text-slate-300">
                Фото загружено / пропущено
              </dt>
              <dd class="mt-1 font-semibold text-slate-900 dark:text-white">
                {{ statNum(runningJob, 'photosUploaded') ?? '—' }} / {{ statNum(runningJob, 'photosSkipped') ?? '—' }}
              </dd>
            </div>
          </template>
        </dl>

        <div
          v-if="errorsOf(runningJob).length"
          class="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
        >
          <p class="mb-1 font-medium">
            Ошибки ({{ errorsOf(runningJob).length }}):
          </p>
          <ul class="list-disc space-y-0.5 pl-5">
            <li
              v-for="(err, i) in errorsOf(runningJob)"
              :key="i"
            >
              {{ err }}
            </li>
          </ul>
        </div>
        <div
          v-if="notesOf(runningJob).length"
          class="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300"
        >
          <p class="mb-1 font-medium">
            Заметки:
          </p>
          <ul class="list-disc space-y-0.5 pl-5">
            <li
              v-for="(note, i) in notesOf(runningJob)"
              :key="i"
            >
              {{ note }}
            </li>
          </ul>
        </div>
        <p
          v-else-if="runningJob.status === 'queued' || runningJob.status === 'running'"
          class="mt-3 text-sm text-slate-500"
        >
          Ожидание воркера слота (опрос очереди ~2с)…
        </p>
      </div>
    </section>

    <!-- История джоб -->
    <section>
      <h2 class="mb-3 text-lg font-semibold text-slate-900 dark:text-white">
        Последние джобы
      </h2>
      <div
        v-if="jobsLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <p
        v-else-if="!jobs.length"
        class="rounded-2xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        Джоб ещё не запускали.
      </p>
      <div
        v-else
        class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
      >
        <table class="w-full min-w-[640px] text-left text-sm">
          <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="px-4 py-3">
                #
              </th>
              <th class="px-4 py-3">
                Источник
              </th>
              <th class="px-4 py-3">
                Режим
              </th>
              <th class="px-4 py-3">
                Статус
              </th>
              <th class="px-4 py-3">
                Создана
              </th>
              <th class="px-4 py-3">
                Завершена
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr
              v-for="j in jobs"
              :key="j.id"
              class="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60"
              @click="selectJob(j)"
            >
              <td class="px-4 py-3 font-mono text-slate-500">
                {{ j.id }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-300">
                {{ sources.find((s) => s.id === j.sourceId)?.name ?? `#${j.sourceId}` }}
              </td>
              <td class="px-4 py-3">
                <code class="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800">{{ j.mode }}</code>
              </td>
              <td class="px-4 py-3">
                <span
                  class="rounded-lg px-2 py-0.5 text-xs font-medium"
                  :class="{
                    'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300': j.status === 'done',
                    'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300': j.status === 'failed',
                    'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300': j.status === 'queued' || j.status === 'running',
                  }"
                >
                  {{ j.status }}
                </span>
              </td>
              <td class="px-4 py-3 text-xs text-slate-500">
                {{ formatDate(j.createdAt) }}
              </td>
              <td class="px-4 py-3 text-xs text-slate-500">
                {{ formatDate(j.finishedAt) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </div>
</template>