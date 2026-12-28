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

/* Силуэты: low-poly, читаемая форма важнее точной геометрии. viewBox 1000×500. */
const shapes: Array<{ code: string; labelKey: string; d: string; cx: number; cy: number }> = [
  {
    code: 'am',
    labelKey: 'home.mapNorthAmerica',
    d: 'M96 84 L156 60 L216 56 L262 76 L268 108 L232 116 L238 148 L212 186 L196 226 L176 250 L160 232 L150 196 L128 172 L98 160 L74 132 L84 104 Z',
    cx: 168,
    cy: 150,
  },
  {
    code: 'am',
    labelKey: 'home.mapSouthAmerica',
    d: 'M232 262 L272 252 L300 274 L306 318 L292 364 L270 410 L252 440 L238 418 L236 372 L220 330 L216 292 Z',
    cx: 262,
    cy: 348,
  },
  {
    code: 'eu',
    labelKey: 'home.mapEurope',
    d: 'M470 76 L516 64 L566 66 L596 84 L588 112 L556 126 L520 122 L494 142 L466 138 L452 116 L458 94 Z',
    cx: 524,
    cy: 104,
  },
  {
    code: 'af',
    labelKey: 'home.mapAfrica',
    d: 'M468 158 L524 148 L578 156 L606 182 L598 218 L574 252 L560 292 L536 330 L512 344 L494 316 L488 274 L464 236 L454 196 Z',
    cx: 530,
    cy: 250,
  },
  {
    code: 'as',
    labelKey: 'home.mapAsia',
    d: 'M604 78 L672 60 L748 62 L820 78 L878 104 L892 138 L862 164 L820 156 L788 182 L756 210 L722 226 L698 258 L668 276 L646 246 L640 208 L610 188 L598 156 L606 120 Z',
    cx: 736,
    cy: 158,
  },
  {
    code: 'oc',
    labelKey: 'home.mapOceania',
    d: 'M794 334 L842 320 L892 330 L916 358 L902 392 L862 404 L820 396 L792 370 Z',
    cx: 852,
    cy: 366,
  },
];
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
            : 'fill-brand-100 hover:fill-brand-300 dark:fill-brand-600/30 dark:hover:fill-brand-500/50'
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
        class="pointer-events-none select-none fill-slate-600 text-[15px] font-semibold dark:fill-slate-300"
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
