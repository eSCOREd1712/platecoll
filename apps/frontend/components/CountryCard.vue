<script setup lang="ts">
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * CountryCard — страна в списках каталога (/, /catalog): название + счётчик
 * типов + чипы кода/статуса (бывшая страна/территория — typology WLP).
 */
interface CountryItem {
  slug: string;
  nameRu: string | null;
  nameEn: string | null;
  code: string | null;
  status: 'current' | 'former' | 'territory';
  typesCount: number;
}

defineProps<{ country: CountryItem }>();
const loc = useLocaleName();
</script>

<template>
  <NuxtLinkLocale
    :to="`/catalog/${country.slug}`"
    class="surface-card group flex items-center justify-between gap-3 p-5 transition hover:border-brand-500/60 hover:shadow-soft"
  >
    <div class="min-w-0">
      <h3 class="truncate text-base font-semibold text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
        {{ loc(country.nameRu, country.nameEn) || country.slug }}
      </h3>
      <div class="mt-1 flex flex-wrap items-center gap-2">
        <span
          v-if="country.code"
          class="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
        >
          {{ country.code }}
        </span>
        <span
          v-if="country.status !== 'current'"
          class="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400"
        >
          {{ $t(country.status === 'former' ? 'catalog.statusFormer' : 'catalog.statusTerritory') }}
        </span>
      </div>
    </div>
    <span
      class="shrink-0 rounded-xl bg-brand-50 px-3 py-2 dark:bg-brand-600/10"
      :aria-label="$t('catalog.typesAria')"
    >
      <span class="block text-lg font-bold text-brand-600 dark:text-brand-400">
        {{ country.typesCount }}
      </span>
    </span>
  </NuxtLinkLocale>
</template>