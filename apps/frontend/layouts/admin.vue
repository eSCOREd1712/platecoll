<script setup lang="ts">
import { useAuth } from '~/composables/useAuth';
import ThemeToggle from '~/components/ThemeToggle.vue';

/**
 * layouts/admin.vue — layout админ-панели с левым вертикальным сайдбаром.
 * Применяется к /admin/** через definePageMeta({ layout: 'admin' }).
 *
 * Адаптив:
 *   - lg+: сайдбар стационарный (sticky, h-dvh, w-64);
 *   - < lg: сайдбар скрыт, открывается бургером как overlay-drawer.
 */
const { user, logout } = useAuth();
const route = useRoute();

const sidebarOpen = ref(false);

const ICON_USERS =
  'M15 19.128a9.38 9.38 0 0 0 2.625.372 9.337 9.337 0 0 0 4.121-.952 4.125 4.125 0 0 0-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 0 1 8.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0 1 11.964-3.07M12 6.375a3.375 3.375 0 1 1-6.75 0 3.375 3.375 0 0 1 6.75 0Zm8.25 2.25a2.625 2.625 0 1 1-5.25 0 2.625 2.625 0 0 1 5.25 0Z';
const ICON_ARROW_LEFT =
  'M10.5 19.5 3 12m0 0 7.5-7.5M3 12h18';
const ICON_FILES =
  'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9-9 0 0 0-9-9Z';
// Разделы задачи 12 (без «Оплаты» — вне MVP, решение 2026-12-26).
const ICON_CATALOG =
  'M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z';
const ICON_IMPORT =
  'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3';
const ICON_FEEDBACK =
  'M21.75 6.75v10.5a2.25 2.25 0 0 1-2.25 2.25h-15a2.25 2.25 0 0 1-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0 0 19.5 4.5h-15a2.25 2.25 0 0 0-2.25 2.25m19.5 0v.243a2.25 2.25 0 0 1-1.07 1.916l-7.5 4.615a2.25 2.25 0 0 1-2.36 0L3.32 8.91a2.25 2.25 0 0 1-1.07-1.916V6.75';
const ICON_RATES =
  'M10.5 6h9.75M10.5 6a1.5 1.5 0 1 1-3 0m3 0a1.5 1.5 0 1 0-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-9.75 0h9.75';
const ICON_AUDIT =
  'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z';
const ICON_I18N =
  'M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418';
// Бэклог задач админки (список строк-задач).
const ICON_BACKLOG =
  'M4 6.75h16M4 12h16M4 17.25h10';

const navItems = [
  { name: 'Пользователи', path: '/admin', icon: ICON_USERS },
  { name: 'Файлы', path: '/admin/files', icon: ICON_FILES },
  { name: 'Каталог', path: '/admin/catalog', icon: ICON_CATALOG },
  { name: 'Импорт', path: '/admin/import', icon: ICON_IMPORT },
  { name: 'Фидбек', path: '/admin/feedback', icon: ICON_FEEDBACK },
  { name: 'Валюты', path: '/admin/settings', icon: ICON_RATES },
  { name: 'Аудит', path: '/admin/audit', icon: ICON_AUDIT },
  { name: 'Переводы', path: '/admin/i18n', icon: ICON_I18N },
  { name: 'Бэклог', path: '/admin/backlog', icon: ICON_BACKLOG },
];

const isActive = (path: string) => route.path === path;

function navigate(path: string) {
  navigateTo(path);
  sidebarOpen.value = false;
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && sidebarOpen.value) sidebarOpen.value = false;
}

let savedBodyOverflow = '';
watch(sidebarOpen, (open) => {
  if (typeof document === 'undefined') return;
  if (open) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  } else {
    document.body.style.overflow = savedBodyOverflow;
  }
});

watch(
  () => route.path,
  () => {
    sidebarOpen.value = false;
  },
);

let lgMedia: MediaQueryList | null = null;
const onLgChange = (e: MediaQueryListEvent) => {
  if (e.matches) sidebarOpen.value = false;
};

onMounted(() => {
  window.addEventListener('keydown', onKeydown);
  lgMedia = window.matchMedia('(min-width: 1024px)');
  lgMedia.addEventListener('change', onLgChange);
});

onUnmounted(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown);
  lgMedia?.removeEventListener('change', onLgChange);
  if (typeof document !== 'undefined') document.body.style.overflow = savedBodyOverflow;
});
</script>

<template>
  <!-- Фон — «фирменный холст» из body (style.css). -->
  <div class="flex min-h-dvh transition-colors duration-200">
    <div
      v-if="sidebarOpen"
      class="fixed inset-0 z-40 bg-black/40 lg:hidden"
      @click="sidebarOpen = false"
    />

    <aside
      class="fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 transform flex-col border-r border-slate-200 bg-white transition-transform duration-200 dark:border-slate-800 dark:bg-slate-950 lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0"
      :class="sidebarOpen ? 'translate-x-0' : '-translate-x-full'"
    >
      <nav
        class="min-h-0 flex-1 overflow-y-auto px-2 py-4"
        aria-label="Навигация админ-панели"
      >
        <button
          class="mb-2 flex w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          @click="navigate('/')"
        >
          <svg
            class="h-[18px] w-[18px] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              :d="ICON_ARROW_LEFT"
            />
          </svg>
          <span class="truncate">Вернуться в приложение</span>
        </button>

        <ul class="flex flex-col gap-1">
          <li
            v-for="item in navItems"
            :key="item.path"
          >
            <button
              class="flex w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-medium transition"
              :class="isActive(item.path)
                ? 'bg-brand-600 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
              :aria-current="isActive(item.path) ? 'page' : undefined"
              @click="navigate(item.path)"
            >
              <svg
                class="h-[18px] w-[18px] shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  :d="item.icon"
                />
              </svg>
              <span class="truncate">{{ item.name }}</span>
            </button>
          </li>
        </ul>
      </nav>

      <div class="shrink-0 border-t border-slate-200 px-3 py-3 dark:border-slate-800">
        <div class="mb-2 flex items-center justify-center">
          <ThemeToggle />
        </div>
        <div class="mb-2 truncate rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-center text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          {{ user?.login }}
        </div>
        <button
          class="flex w-full items-center justify-center gap-2 rounded-xl border border-red-200 px-3 py-2 text-sm font-medium text-red-600 transition hover:bg-red-50 dark:border-red-900/50 dark:text-red-300 dark:hover:bg-red-950/40"
          @click="logout"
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
            d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6a2.25 2.25 0 0 0-2.25 2.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15M12 9l-3 3m0 0 3 3m-3-3h12.75"
          /></svg>
          <span>Выйти</span>
        </button>
      </div>
    </aside>

    <div class="flex min-w-0 flex-1 flex-col">
      <header class="sticky top-0 z-30 shrink-0 border-b border-slate-200/80 bg-white/85 backdrop-blur-xl transition-colors duration-200 dark:border-slate-800 dark:bg-slate-950/85 lg:hidden">
        <div class="flex items-center gap-2 px-3 py-2.5 sm:px-6">
          <button
            class="rounded-lg p-2 text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            aria-label="Открыть меню"
            @click="sidebarOpen = true"
          >
            <svg
              class="h-6 w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            ><path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5"
            /></svg>
          </button>
          <h1 class="truncate text-lg font-semibold text-slate-950 dark:text-white">
            Admin Panel
          </h1>
        </div>
      </header>

      <main class="mx-auto w-full max-w-7xl flex-1 px-3 py-4 sm:px-6 sm:py-6 lg:px-8">
        <slot />
      </main>
    </div>
  </div>
</template>