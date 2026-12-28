<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/backlog — бэклог задач админки (admin-only CRUD):
 *   GET  /api/admin/backlog                 — список, новые первыми;
 *   POST /api/admin/backlog {title}         — добавить (≤2000 символов);
 *   PATCH /api/admin/backlog/:id {status}   — переключение open↔done;
 *   DELETE /api/admin/backlog/:id           — удалить.
 * Выполненные (done) показаны серым с перечёркиванием и опущены вниз списка;
 * внутри групп порядок серверный (новые первыми, сортировка устойчива).
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

const TITLE_MAX = 2000;

interface BacklogItem {
  id: number;
  /** Автономер B-<num>: стабильный идентификатор, не переиспользуется после удаления. */
  num: number;
  title: string;
  status: 'open' | 'done';
  createdAt: string;
}

const api = useApi();

const items = ref<BacklogItem[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const title = ref('');
const adding = ref(false);
const busyId = ref<number | null>(null);

const load = async () => {
  loading.value = true;
  error.value = null;
  try {
    items.value = await api.request<BacklogItem[]>('/admin/backlog');
  } catch (e) {
    error.value = 'Не удалось загрузить бэклог';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(load);

// Открытые сверху, выполненные снизу; внутри групп — порядок сервера
// (Array.prototype.sort устойчив, поэтому относительный порядок сохраняется).
const sortedItems = computed(() =>
  [...items.value].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done')),
);

const remaining = computed(() => TITLE_MAX - title.value.length);

const add = async () => {
  const trimmed = title.value.trim();
  if (!trimmed || adding.value) return;
  adding.value = true;
  error.value = null;
  try {
    await api.request('/admin/backlog', { method: 'POST', body: { title: trimmed.slice(0, TITLE_MAX) } });
    title.value = '';
    await load();
  } catch (e) {
    error.value = 'Не удалось добавить запись';
    console.error(e);
  } finally {
    adding.value = false;
  }
};

const toggle = async (item: BacklogItem) => {
  if (busyId.value != null) return;
  busyId.value = item.id;
  error.value = null;
  try {
    await api.request(`/admin/backlog/${item.id}`, {
      method: 'PATCH',
      body: { status: item.status === 'open' ? 'done' : 'open' },
    });
    await load();
  } catch (e) {
    error.value = 'Не удалось изменить статус';
    console.error(e);
  } finally {
    busyId.value = null;
  }
};

const remove = async (item: BacklogItem) => {
  if (busyId.value != null) return;
  busyId.value = item.id;
  error.value = null;
  try {
    await api.request(`/admin/backlog/${item.id}`, { method: 'DELETE' });
    await load();
  } catch (e) {
    error.value = 'Не удалось удалить запись';
    console.error(e);
  } finally {
    busyId.value = null;
  }
};

const formatDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString('ru-RU');
  } catch {
    return iso;
  }
};
</script>

<template>
  <div>
    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
        Бэклог
      </h1>
      <p class="text-sm text-slate-700 dark:text-slate-300">
        Задачи и пожелания: новые записи добавляются сюда, выполнены — перечёркнуты и уходят вниз.
      </p>
    </div>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <!-- Новая запись -->
    <form
      class="mb-6 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
      @submit.prevent="add"
    >
      <label
        for="backlog-title"
        class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300"
      >
        Новая запись
      </label>
      <textarea
        id="backlog-title"
        v-model="title"
        rows="3"
        maxlength="2000"
        placeholder="Что нужно сделать? (до 2000 символов)"
        class="w-full resize-y rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
      />
      <div class="mt-2 flex items-center justify-between gap-3">
        <span
          class="text-xs"
          :class="remaining < 100 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'"
        >
          осталось {{ remaining }} симв.
        </span>
        <button
          type="submit"
          class="rounded-xl bg-brand-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!title.trim() || adding"
        >
          {{ adding ? 'Добавляем…' : 'Добавить' }}
        </button>
      </div>
    </form>

    <div
      v-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <!-- Список -->
    <div
      v-else
      class="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900"
    >
      <div
        v-for="item in sortedItems"
        :key="item.id"
        class="flex items-start gap-3 px-4 py-3"
      >
        <!-- Чекбокс статуса -->
        <button
          type="button"
          class="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border transition"
          :class="item.status === 'done'
            ? 'border-brand-600 bg-brand-600 text-white'
            : 'border-slate-300 bg-white text-transparent hover:border-brand-500 dark:border-slate-600 dark:bg-slate-950'"
          :aria-label="item.status === 'done' ? 'Вернуть в открытые' : 'Отметить выполненной'"
          :title="item.status === 'done' ? 'Вернуть в открытые' : 'Отметить выполненной'"
          :disabled="busyId === item.id"
          @click="toggle(item)"
        >
          <svg
            class="h-3.5 w-3.5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.5"
          ><path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="m4.5 12.75 6 6 9-13.5"
          /></svg>
        </button>

        <div class="min-w-0 flex-1">
          <!-- Автономер B-<num>: по нему задачи упоминаются в чате и backlog.md. -->
          <span
            class="mr-2 inline-block shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 align-middle text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            :class="item.status === 'done' ? 'opacity-60' : ''"
          >B-{{ item.num }}</span>
          <p
            class="inline text-sm break-words"
            :class="item.status === 'done'
              ? 'text-slate-400 line-through dark:text-slate-500'
              : 'text-slate-900 dark:text-white'"
          >
            {{ item.title }}
          </p>
          <p class="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
            {{ formatDate(item.createdAt) }}
          </p>
        </div>

        <!-- Удалить -->
        <button
          type="button"
          class="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-300"
          aria-label="Удалить запись"
          title="Удалить"
          :disabled="busyId === item.id"
          @click="remove(item)"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          ><path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="m14.74 9-.35 9.75m-.78-9.75L13.26 18.75M19.24 6.75h-1.5m-12.73 0h-1.5m2.24 0 .86 12.48a2.25 2.25 0 0 0 2.24 2.1h6.13a2.25 2.25 0 0 0 2.24-2.1l.86-12.48m-3.74 0a4.5 4.5 0 0 0-9 0m1.5 0a3 3 0 0 1 6 0"
          /></svg>
        </button>
      </div>

      <div
        v-if="!sortedItems.length"
        class="px-4 py-8 text-center text-sm text-slate-500"
      >
        Пусто — добавьте первую запись.
      </div>
    </div>
  </div>
</template>