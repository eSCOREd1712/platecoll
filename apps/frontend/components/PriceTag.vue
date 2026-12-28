<script setup lang="ts">
/**
 * PriceTag — цена в витрине/коллекции (задача 11): RUB + конвертация USD/EUR.
 * Формула (архитектура §5.3, задача 06): price_usd = ceil2(priceRub / rates.usd),
 * курс эффективный (ручной админа | ЦБ) × (1 + margin%/100) — отдаёт GET /rates/current.
 * Курс грузится ОДИН раз на страницу: все экземпляры PriceTag делят key
 * 'rates-current' (useAsyncData дедуплицирует запрос в рамках рендера).
 * Курс недоступен (null/ошибка) → показываем только RUB (поведение бэкенда convertRubTo).
 */
interface CurrentRates {
  usd: number | null;
  eur: number | null;
  updatedAt: string | null;
  marginPercent: number;
}

const props = defineProps<{ priceRub: number | null }>();

const { data: rates } = await useAsyncData<CurrentRates | null>(
  'rates-current',
  () => useApi().request<CurrentRates>('/rates/current'),
  { default: () => null },
);

/** Округление вверх до 2 знаков — как backend roundUp2 (задача 06). */
function ceil2(value: number): number {
  return Math.ceil(value * 100) / 100;
}

const usd = computed(() =>
  props.priceRub != null && rates.value?.usd ? ceil2(props.priceRub / rates.value.usd) : null,
);
const eur = computed(() =>
  props.priceRub != null && rates.value?.eur ? ceil2(props.priceRub / rates.value.eur) : null,
);
</script>

<template>
  <span class="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
    <span class="font-semibold text-slate-950 dark:text-white">
      {{ priceRub?.toLocaleString('ru-RU') }}&nbsp;₽
    </span>
    <span
      v-if="usd != null"
      class="text-slate-700 dark:text-slate-300"
    >≈ ${{ usd }}</span>
    <span
      v-if="eur != null"
      class="text-slate-700 dark:text-slate-300"
    >≈ €{{ eur }}</span>
  </span>
</template>