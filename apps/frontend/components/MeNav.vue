<script setup lang="ts">
import { NuxtLink, NuxtLinkLocale } from '#components';
import { useApi } from '~/composables/useApi';

/**
 * MeNav — вкладки личного кабинета (задача 12): Коллекция / Сообщения / Профиль.
 * Бейдж непрочитанных на «Сообщениях» — клиентский GET /messages/unread-count
 * под <ClientOnly>: SSR-HTML одинаков для всех пользователей (как в default layout).
 */
const props = defineProps<{ active: 'collection' | 'messages' | 'profile' }>();

const unread = ref<number | null>(null);

const loadUnread = async () => {
  try {
    const res = await useApi().request<{ unread: number }>('/messages/unread-count');
    unread.value = res.unread;
  } catch {
    unread.value = null; // не залогинены / API недоступен — бейджа нет
  }
};

onMounted(() => {
  void loadUnread();
});

// После входа/выхода или перехода между вкладками ЛК счётчик обновляется.
const route = useRoute();
watch(() => route.fullPath, () => {
  void loadUnread();
});

// Подписи вкладок через i18n (задача 15, единый стиль с остальным UI);
// ru-значения совпадают с прежним хардкодом — поведение/тесты не меняются.
// «В каталог» (28.12) — выход из ЛК в каталог; активной в ЛК не бывает,
// ссылка локале-зависимая (в EN — /en/catalog).
const tabs = [
  { key: 'collection', labelKey: 'nav.collection', path: '/me/collection' },
  { key: 'messages', labelKey: 'nav.messages', path: '/me/messages' },
  { key: 'profile', labelKey: 'nav.profile', path: '/me/profile' },
  { key: 'catalog', labelKey: 'nav.toCatalog', path: '/catalog' },
] as const;
</script>

<template>
  <nav
    class="mb-6 flex flex-wrap items-center gap-2"
    :aria-label="$t('nav.meAria')"
  >
    <component
      :is="tab.key === 'catalog' ? NuxtLinkLocale : NuxtLink"
      v-for="tab in tabs"
      :key="tab.key"
      :to="tab.path"
      class="relative inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium transition"
      :class="props.active === tab.key
        ? 'bg-brand-600 text-white shadow-sm'
        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'"
      :aria-current="props.active === tab.key ? 'page' : undefined"
    >
      {{ $t(tab.labelKey) }}
      <ClientOnly>
        <span
          v-if="tab.key === 'messages' && unread"
          class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-xs font-semibold text-white"
          :title="`Непрочитанных: ${unread}`"
        >
          {{ unread > 99 ? '99+' : unread }}
        </span>
      </ClientOnly>
    </component>
  </nav>
</template>