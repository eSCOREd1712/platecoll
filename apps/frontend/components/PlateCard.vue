<script setup lang="ts">
import { useLocaleName } from '~/composables/useLocaleName';

/**
 * PlateCard — карточка типа номера в списках каталога (задача 11).
 * Эталонного фото в списочных ответах нет (только referenceFileId без fileKey),
 * поэтому карточка текстовая: регион/slug + категория + rarity-бейдж.
 */
interface PlateTypeItem {
  slug: string;
  region: string | null;
  rarity: number | null;
  category: { slug: string; nameRu: string; nameEn: string };
}

defineProps<{ item: PlateTypeItem }>();
const loc = useLocaleName();
</script>

<template>
  <NuxtLinkLocale
    :to="`/plates/${item.slug}`"
    class="surface-card group flex flex-col gap-3 p-5 transition hover:border-brand-500/60 hover:shadow-soft"
  >
    <div class="flex items-start justify-between gap-3">
      <h3 class="text-base font-semibold text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
        {{ item.region || item.slug }}
      </h3>
      <!-- rarity: null = «не оценён» (решение 2026-12-26, импорт псевдозначений не ставит). -->
      <span
        class="shrink-0 rounded-lg px-2 py-1 text-xs font-medium"
        :class="
          item.rarity == null
            ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
        "
      >
        {{ item.rarity ?? $t('rarity.notRated') }}
      </span>
    </div>
    <p class="text-sm text-slate-500 dark:text-slate-400">
      {{ loc(item.category.nameRu, item.category.nameEn) }}
    </p>
  </NuxtLinkLocale>
</template>