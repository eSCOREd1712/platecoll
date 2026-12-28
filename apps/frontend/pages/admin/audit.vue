<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/audit — аудит действий (задача 12): GET /api/audit (admin-only).
 * Колонки кто/что/когда: actorLogin, action+entity(+entityId), createdAt,
 * детали — свёрнуты в detailsJsonb (title-подсказка).
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

interface AuditItem {
  id: number;
  actorId: number | null;
  actorLogin: string | null;
  action: string;
  entity: string;
  entityId: number | null;
  detailsJsonb: Record<string, unknown> | null;
  createdAt: string;
}

const api = useApi();

const items = ref<AuditItem[]>([]);
const total = ref(0);
const loading = ref(true);
const error = ref<string | null>(null);
const page = ref(0);
const pageSize = 50;
const filterActor = ref('');
const filterAction = ref('');

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

const load = async () => {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.request<{ items: AuditItem[]; total: number }>('/audit', {
      params: { limit: pageSize, offset: page.value * pageSize },
    });
    // Фильтры по актору/действию — клиентские (API отдаёт последние записи).
    items.value = res.items.filter((i) => {
      if (filterActor.value && !(i.actorLogin ?? '').toLowerCase().includes(filterActor.value.toLowerCase())) {
        return false;
      }
      if (filterAction.value && !i.action.includes(filterAction.value)) return false;
      return true;
    });
    total.value = res.total;
  } catch (e) {
    error.value = 'Не удалось загрузить аудит';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(load);

const onFilterInput = () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    page.value = 0;
    void load();
  }, 350);
};

const totalPages = () => Math.max(1, Math.ceil(total.value / pageSize));
const goToPage = (p: number) => {
  if (p < 0 || p >= totalPages()) return;
  page.value = p;
  void load();
};

const detailsText = (d: Record<string, unknown> | null): string => {
  if (!d) return '';
  try {
    return JSON.stringify(d);
  } catch {
    return '';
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
    <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
          Аудит
        </h1>
        <p class="text-sm text-slate-700 dark:text-slate-300">
          Кто/что/когда: мутации каталога, импорта, настроек, пользователей.
        </p>
      </div>
      <div class="flex gap-2">
        <input
          v-model="filterActor"
          type="text"
          placeholder="Актор…"
          class="w-32 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          @input="onFilterInput"
        >
        <input
          v-model="filterAction"
          type="text"
          placeholder="Действие…"
          class="w-40 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          @input="onFilterInput"
        >
        <button
          class="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          @click="load"
        >
          Обновить
        </button>
      </div>
    </div>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <div
      v-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <div
      v-else
      class="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      <table class="w-full min-w-[720px] text-left text-sm">
        <thead class="border-b border-slate-200 text-xs text-slate-500 uppercase dark:border-slate-800 dark:text-slate-400">
          <tr>
            <th class="px-4 py-3">
              Когда
            </th>
            <th class="px-4 py-3">
              Кто
            </th>
            <th class="px-4 py-3">
              Что
            </th>
            <th class="px-4 py-3">
              Сущность
            </th>
            <th class="px-4 py-3">
              Детали
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
          <tr
            v-for="item in items"
            :key="item.id"
            class="align-top"
          >
            <td class="px-4 py-3 whitespace-nowrap text-slate-700 dark:text-slate-300">
              {{ formatDate(item.createdAt) }}
            </td>
            <td class="px-4 py-3 font-medium text-slate-900 dark:text-white">
              {{ item.actorLogin ?? (item.actorId == null ? 'система' : `#${item.actorId}`) }}
            </td>
            <td class="px-4 py-3">
              <code class="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800">{{ item.action }}</code>
            </td>
            <td class="px-4 py-3 text-slate-600 dark:text-slate-300">
              {{ item.entity }}<template v-if="item.entityId != null">
                #{{ item.entityId }}
              </template>
            </td>
            <td class="max-w-72 px-4 py-3">
              <span
                v-if="detailsText(item.detailsJsonb)"
                class="block truncate text-xs text-slate-700 dark:text-slate-300"
                :title="detailsText(item.detailsJsonb)"
              >
                {{ detailsText(item.detailsJsonb) }}
              </span>
              <span
                v-else
                class="text-xs text-slate-300 dark:text-slate-600"
              >—</span>
            </td>
          </tr>
          <tr v-if="!items.length">
            <td
              colspan="5"
              class="px-4 py-8 text-center text-slate-500"
            >
              Записей нет.
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div
      v-if="!loading && total > pageSize"
      class="mt-4 flex items-center justify-between text-sm text-slate-500"
    >
      <button
        class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
        :disabled="page === 0"
        @click="goToPage(page - 1)"
      >
        ← Предыдущая
      </button>
      <span>Стр. {{ page + 1 }} из {{ totalPages() }} (всего {{ total }})</span>
      <button
        class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
        :disabled="page + 1 >= totalPages()"
        @click="goToPage(page + 1)"
      >
        Следующая →
      </button>
    </div>
  </div>
</template>