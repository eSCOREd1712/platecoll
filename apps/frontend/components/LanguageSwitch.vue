<script setup lang="ts">
// Переключатель языка RU/EN (задача 10): ru — дефолт (без префикса), en — /en.
// setLocale из @nuxtjs/i18n сам переносит на текущий маршрут с нужным префиксом.
// Размещение на страницах — задача 11; здесь только компонент.
const { locale, setLocale } = useI18n();

function switchTo(code: 'ru' | 'en'): void {
  if (locale.value === code) return;
  void setLocale(code);
}
</script>

<template>
  <div
    class="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-900"
    role="group"
    :aria-label="$t('nav.language')"
  >
    <button
      v-for="lang in (['ru', 'en'] as const)"
      :key="lang"
      type="button"
      :aria-pressed="locale === lang"
      class="rounded-lg px-2 py-1 text-xs font-medium uppercase transition sm:px-2.5 sm:py-1.5"
      :class="
        locale === lang
          ? // Выбранная локаль — явный бренд-бейдж: в светлой теме белый пилюль
            // на белом контейнере сливался (скриншот пользователя 28.12).
            'bg-brand-600 text-white shadow-sm'
          : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
      "
      @click="switchTo(lang)"
    >
      {{ lang }}
    </button>
  </div>
</template>