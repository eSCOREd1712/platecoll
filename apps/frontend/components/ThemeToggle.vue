<script setup lang="ts">
import { useTheme } from '@/composables/useTheme';

const { toggleTheme } = useTheme();
</script>

<template>
  <div class="flex items-center gap-2">
    <!-- Одна иконка light/dark (решение пользователя 2026-12-27: сегментный переключатель убран) -->
    <button
      class="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 sm:h-9 sm:w-9"
      :aria-label="$t('nav.themeToggle')"
      @click="toggleTheme"
    >
      <!-- Обе иконки в DOM, видимость по классу темы на <html> (SSR знает его
           из cookie через plugin/theme.server) — нет hydration-расхождений. -->
      <svg
        class="hidden h-5 w-5 dark:block"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
      ><path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M21 12.79A9 9 0 1 1 11.21 3c0 .24-.01.48-.01.72A9 9 0 0 0 20.28 12c.24 0 .48 0 .72-.01Z"
      /></svg>
      <svg
        class="h-5 w-5 dark:hidden"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
      ><path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M12 3v2.25M12 18.75V21M4.72 4.72l1.59 1.59M17.69 17.69l1.59 1.59M3 12h2.25M18.75 12H21M4.72 19.28l1.59-1.59M17.69 6.31l1.59-1.59M15.75 12A3.75 3.75 0 1 1 8.25 12a3.75 3.75 0 0 1 7.5 0Z"
      /></svg>
    </button>
  </div>
</template>