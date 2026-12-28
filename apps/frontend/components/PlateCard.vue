<script setup lang="ts">
import { useLocaleName } from '~/composables/useLocaleName';
import { usePeriodTitle } from '~/composables/usePeriodTitle';

/**
 * PlateCard — карточка типа номера в списках каталога (задача 11; плотная
 * версия — задача 15). Эталонного фото в списочных ответах нет (только
 * referenceFileId без fileKey), поэтому карточка текстовая: регион/slug +
 * категория + rarity-бейдж (число или «не оценён») + страна/период мелко
 * (поля country/period добавлены в GET /catalog/types задачей 15).
 */
interface PlateTypeItem {
  slug: string;
  region: string | null;
  rarity: number | null;
  category: { slug: string; nameRu: string; nameEn: string };
  country?: { slug: string; nameRu: string | null; nameEn: string | null } | null;
  period?: { titleRu: string | null; titleEn: string | null; fromYear: number | null; toYear: number | null } | null;
}

const props = defineProps<{ item: PlateTypeItem }>();
const loc = useLocaleName();
const periodLabel = usePeriodTitle();

/**
 * Заголовок карточки: локализованная категория (slug — английские слова, в RU
 * не показываем; i18n-sweep). Fallback — регион/slug, когда категории нет.
 */
const title = computed(() => {
  const c = props.item.category;
  const name = c ? loc(c.nameRu, c.nameEn) : '';
  if (name) return name;
  return props.item.region || props.item.slug;
});

/** «Страна · период» (период — заголовок или годовой диапазон), одной строкой. */
const meta = computed(() => {
  const parts: string[] = [];
  const c = props.item.country;
  if (c) parts.push(loc(c.nameRu, c.nameEn) || c.slug);
  const p = props.item.period;
  if (p) {
    let label = periodLabel(p);
    if (!label) {
      if (p.fromYear != null && p.toYear != null) label = `${p.fromYear}–${p.toYear}`;
      else if (p.fromYear != null) label = `${p.fromYear}–…`;
      else if (p.toYear != null) label = `…–${p.toYear}`;
    }
    if (label) parts.push(label);
  }
  return parts.join(' · ');
});
</script>

<template>
  <NuxtLinkLocale
    :to="`/plates/${item.slug}`"
    class="surface-card group flex flex-col gap-2 p-4 transition hover:border-brand-500/60 hover:shadow-soft"
  >
    <div class="flex items-start justify-between gap-3">
      <h3 class="text-base font-semibold text-slate-950 transition group-hover:text-brand-600 dark:text-white dark:group-hover:text-brand-400">
        {{ title }}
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
    <p class="text-sm text-slate-700 dark:text-slate-300">
      {{ loc(item.category.nameRu, item.category.nameEn) }}
    </p>
    <!-- Страна/период мелко (задача 15): пусто, если поля не пришли из API. -->
    <p
      v-if="meta"
      class="text-xs text-slate-400 dark:text-slate-500"
    >
      {{ meta }}
    </p>
  </NuxtLinkLocale>
</template>