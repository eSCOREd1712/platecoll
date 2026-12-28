<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/feedback — обращения обратной связи (задача 12, API задачи 08):
 * GET /api/admin/feedback (алиас /api/feedback) + PATCH /:id {status:'done'}.
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

interface FeedbackItem {
  id: number;
  userId: number;
  body: string;
  status: 'new' | 'done';
  emailedAt: string | null;
  createdAt: string;
}

const api = useApi();

const items = ref<FeedbackItem[]>([]);
const total = ref(0);
const loading = ref(true);
const error = ref<string | null>(null);
const page = ref(0);
const pageSize = 20;
const onlyNew = ref(false);

const userNames = reactive<Record<number, string>>({});
const doneId = ref<number | null>(null);

const totalPages = () => Math.max(1, Math.ceil(total.value / pageSize));

const ensureUser = async (userId: number) => {
  if (userNames[userId] !== undefined) return;
  try {
    const p = await api.request<{ login?: string; id: number }>(`/users/${userId}`);
    userNames[userId] = p.login || `#${p.id}`;
  } catch {
    userNames[userId] = `#${userId}`;
  }
};

const load = async () => {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.request<{ items: FeedbackItem[]; total: number }>('/admin/feedback', {
      params: { limit: pageSize, offset: page.value * pageSize },
    });
    // Фильтр «только новые» — на клиенте (API отдаёт все, новые первыми).
    items.value = onlyNew.value ? res.items.filter((i) => i.status === 'new') : res.items;
    total.value = res.total;
    await Promise.all([...new Set(res.items.map((i) => i.userId))].map(ensureUser));
  } catch (e) {
    error.value = 'Не удалось загрузить обращения';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(load);

watch(onlyNew, () => {
  page.value = 0;
  void load();
});

const goToPage = (p: number) => {
  if (p < 0 || p >= totalPages()) return;
  page.value = p;
  void load();
};

const markDone = async (item: FeedbackItem) => {
  doneId.value = item.id;
  error.value = null;
  try {
    await api.request(`/admin/feedback/${item.id}`, {
      method: 'PATCH',
      body: { status: 'done' },
    });
    await load();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось обновить статус';
  } finally {
    doneId.value = null;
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
    <div class="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
        Фидбек
      </h1>
      <label class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <input
          v-model="onlyNew"
          type="checkbox"
          class="h-4 w-4 rounded border-slate-300"
        >
        Только новые
      </label>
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

    <p
      v-else-if="!items.length"
      class="rounded-2xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
    >
      Обращений нет.
    </p>

    <ul
      v-else
      class="flex flex-col gap-3"
    >
      <li
        v-for="item in items"
        :key="item.id"
        class="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
        :class="item.status === 'new' ? 'border-l-4 border-l-brand-500' : ''"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 text-sm">
            <span class="font-semibold text-slate-900 dark:text-white">
              {{ userNames[item.userId] ?? `#${item.userId}` }}
            </span>
            <span
              class="rounded-lg px-2 py-0.5 text-xs font-medium"
              :class="item.status === 'new'
                ? 'bg-brand-100 text-brand-700 dark:bg-brand-600/20 dark:text-brand-300'
                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'"
            >
              {{ item.status === 'new' ? 'Новое' : 'Выполнено' }}
            </span>
            <span
              v-if="!item.emailedAt"
              class="rounded-lg bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
              title="Письмо админу не отправлено (сбой почты)"
            >
              без письма
            </span>
          </div>
          <span class="text-xs text-slate-400">{{ formatDate(item.createdAt) }}</span>
        </div>
        <p class="mt-2 text-sm whitespace-pre-line text-slate-700 dark:text-slate-300">
          {{ item.body }}
        </p>
        <div
          v-if="item.status === 'new'"
          class="mt-3"
        >
          <button
            class="inline-flex items-center rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            :disabled="doneId === item.id"
            @click="markDone(item)"
          >
            {{ doneId === item.id ? 'Обновление…' : 'Отметить выполненным' }}
          </button>
        </div>
      </li>
    </ul>

    <!-- Пагинация -->
    <div
      v-if="!loading && total > pageSize"
      class="mt-4 flex items-center justify-between text-sm text-slate-500"
    >
      <button
        class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
        :disabled="page === 0"
        @click="goToPage(page - 1)"
      >
        ← Новее
      </button>
      <span>Стр. {{ page + 1 }} из {{ totalPages() }} (всего {{ total }})</span>
      <button
        class="rounded-lg border border-slate-300 px-3 py-1.5 disabled:opacity-40 dark:border-slate-700"
        :disabled="page + 1 >= totalPages()"
        @click="goToPage(page + 1)"
      >
        Старше →
      </button>
    </div>
  </div>
</template>