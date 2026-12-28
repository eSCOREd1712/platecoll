<script setup lang="ts">
/**
 * RarityBadge — бейдж редкости: «★ 8/10»; без оценки — нейтральный «Не оценён»
 * (rarity=null, решение 2026-12-26). Решение пользователя 28.12: редкость —
 * возле фото/номера карточки, а не текстом в строке описания.
 * Палитра — та же, что в PlateCard (янтарная для оценки, серый для «не оценён»).
 */
defineProps<{ value: number | null }>();
</script>

<template>
  <span
    class="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-medium"
    :class="
      value == null
        ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
        : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
    "
    :title="$t('rarity.title')"
  >
    <svg
      v-if="value != null"
      class="h-3 w-3"
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    ><path
      d="M12 2l2.9 6.26 6.6.56-5 4.44 1.5 6.49L12 16.9 5.99 19.75l1.5-6.49-5-4.44 6.61-.56L12 2z"
    /></svg>
    <template v-if="value != null">{{ value }}/10</template>
    <template v-else>{{ $t('rarity.notRated') }}</template>
  </span>
</template>
