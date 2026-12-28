<script setup lang="ts">
/**
 * WorldMap — стилизованная карта мира на главной (решение пользователя 28.12):
 * континенты — кликабельные области (наведение подсвечивает, клик ведёт в
 * каталог континента). «Америки» — одна сущность каталога (am), на карте
 * два силуэта (Северная и Южная). «Прочее» на карту НЕ наносится — отдельная
 * плитка рядом (решение пользователя). Подпись с количеством — снизу.
 * Без зависимостей: рукописные упрощённые силуэты (низкополигональные,
 * читаемые силуэты важнее картографической точности).
 */
export interface MapContinent {
  code: string;
  nameRu: string;
  nameEn: string;
  countriesCount: number;
  typesCount: number;
}

const props = defineProps<{ continents: MapContinent[] }>();
const emit = defineEmits<{ select: [code: string] }>();

import pathsData from '~/utils/world-map-paths.json';

const { locale } = useI18n();
const hovered = ref<string | null>(null);

/** Название + счётчики выбранного/наведённого континента (подпись под картой). */
const caption = computed(() => {
  const code = hovered.value;
  const c = code ? props.continents.find((x) => x.code === code) : null;
  if (!c) return null;
  const name = locale.value === 'ru' ? c.nameRu : c.nameEn;
  const countries = locale.value === 'ru' ? `${c.countriesCount} стран` : `${c.countriesCount} countries`;
  const types = locale.value === 'ru' ? `${c.typesCount} типов` : `${c.typesCount} types`;
  return { name, stats: `${countries} · ${types}` };
});

const go = (code: string) => {
  hovered.value = null;
  emit('select', code);
};

/* Силуэты — реальные контуры (Natural Earth 110m), собраны
   scripts/build-world-map.mjs; файл перегенерируется скриптом при обновлении данных. */
interface MapShape {
  code: string;
  labelKey: string;
  d: string;
  cx: number;
  cy: number;
}
const shapes = pathsData as MapShape[];
</script>

<template>
  <div>
    <svg
      viewBox="0 0 1000 500"
      class="w-full rounded-2xl border border-slate-200/80 bg-white/70 shadow-soft dark:border-slate-800 dark:bg-slate-900/70"
      role="group"
      :aria-label="$t('home.selectContinent')"
    >
      <path
        v-for="s in shapes"
        :key="s.labelKey"
        :d="s.d"
        class="cursor-pointer transition-colors"
        :class="
          hovered && hovered !== s.code
            ? 'fill-slate-200 dark:fill-slate-800'
            : hovered === s.code
              ? 'fill-brand-500'
              : 'fill-brand-100 dark:fill-brand-600/30'
        "
        role="button"
        tabindex="0"
        :aria-label="$t(s.labelKey)"
        @mouseenter="hovered = s.code"
        @mouseleave="hovered = null"
        @focus="hovered = s.code"
        @blur="hovered = null"
        @click="go(s.code)"
        @keydown.enter="go(s.code)"
        @keydown.space.prevent="go(s.code)"
      >
        <title>{{ $t(s.labelKey) }}</title>
      </path>
      <!-- Подписи континентов на карте -->
      <text
        v-for="s in shapes"
        :key="'t-' + s.labelKey"
        :x="s.cx"
        :y="s.cy"
        text-anchor="middle"
        class="pointer-events-none select-none text-[15px] font-semibold text-slate-700 dark:text-white"
        fill="currentColor"
        :class="{ 'opacity-30': hovered && hovered !== s.code }"
        style="paint-order: stroke; stroke: #f8fafc; stroke-width: 5px; stroke-linejoin: round; stroke-opacity: 0.8;"
      >
        {{ $t(s.labelKey) }}
      </text>
    </svg>

    <!-- Подпись с статистикой наведённого континента -->
    <p
      class="mt-3 h-5 text-sm text-slate-700 dark:text-slate-300"
      aria-live="polite"
    >
      <template v-if="caption">
        <span class="font-semibold text-brand-700 dark:text-brand-300">{{ caption.name }}</span>
        <span class="ml-2">{{ caption.stats }}</span>
      </template>
      <template v-else>
        {{ $t('home.selectContinent') }}
      </template>
    </p>
  </div>
</template>
