<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * HeaderMessagesLink — иконка письма в шапке (между темой и «Кабинетом»),
 * переход в интерфейс переписок /me/messages. Бейдж — количество непрочитанных
 * (GET /messages/unread-count). Рендерится только залогиненным (внутри
 * auth-блока layout). Обновление счётчика: mount + смена маршрута — тот же
 * паттерн, что в MeNav (после прочтения письма бейдж догоняет при переходе).
 */
const unread = ref<number | null>(null);

const loadUnread = async () => {
  try {
    const res = await useApi().request<{ unread: number }>('/messages/unread-count');
    unread.value = res.unread;
  } catch {
    unread.value = null; // сессия истекла / API недоступен — бейджа нет
  }
};

const route = useRoute();
onMounted(() => {
  void loadUnread();
});
watch(
  () => route.fullPath,
  () => {
    void loadUnread();
  },
);
</script>

<template>
  <NuxtLink
    to="/me/messages"
    class="relative inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-900 transition hover:bg-slate-50 sm:h-9 sm:w-9 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
    :aria-label="$t('nav.messages')"
    :title="$t('nav.messages')"
  >
    <svg
      class="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    ><rect
      x="3"
      y="5"
      width="18"
      height="14"
      rx="2"
    /><path
      stroke-linecap="round"
      stroke-linejoin="round"
      d="m3.5 6.5 8.5 6 8.5-6"
    /></svg>
    <span
      v-if="unread"
      class="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-none text-white"
    >{{ unread > 99 ? '99+' : unread }}</span>
  </NuxtLink>
</template>
