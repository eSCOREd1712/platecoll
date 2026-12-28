<script setup lang="ts">
/**
 * ProfileInstanceCard — карточка экземпляра в публичной коллекции профиля
 * (задача пользователя 28.12): фото номера + краткое описание (страна ·
 * категория · годы) + статус + цена. Карточка целиком — ссылка на страницу
 * типа (витрина), если тип жив. В отличие от InstanceCard — без аватара
 * владельца (на его же странице он избыточен).
 *
 * Палитра статусов — та же, что в InstanceCard (задача 15), держать синхронно.
 */
const props = defineProps<{
  number?: string | null;
  status: 'in_collection' | 'want' | 'for_exchange' | 'for_sale';
  priceRub?: number | null;
  comment?: string | null;
  /** «Куба · Гражданские · 1973–н.в.» — собирается на странице (локализация там). */
  title?: string | null;
  /** Публичный URL фото экземпляра (/api/files/public-stream) или null. */
  photoUrl?: string | null;
  typeSlug?: string | null;
  /** Редкость типа 0–10 (бейдж возле фото, решение пользователя 28.12). */
  rarity?: number | null;
}>();

const STATUS_CLASSES: Record<string, string> = {
  in_collection: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  want: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
  for_sale: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  for_exchange: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

const linkComponent = computed(() =>
  props.typeSlug ? resolveComponent('NuxtLinkLocale') : 'div',
);
</script>

<template>
  <component
    :is="linkComponent"
    :to="typeSlug ? `/plates/${typeSlug}` : undefined"
    class="surface-card flex items-stretch gap-3 p-3 transition-shadow hover:shadow-md"
  >
    <img
      v-if="photoUrl"
      :src="photoUrl"
      :alt="number ?? ''"
      loading="lazy"
      class="h-20 w-28 shrink-0 self-center rounded-lg border border-slate-200 object-cover dark:border-slate-700"
    >
    <div
      v-else
      class="flex h-20 w-28 shrink-0 self-center items-center justify-center rounded-lg border border-dashed border-slate-300 text-slate-400 dark:border-slate-700 dark:text-slate-600"
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        class="h-7 w-7"
      >
        <rect
          x="3"
          y="7"
          width="18"
          height="10"
          rx="2"
        />
        <path
          d="M7 12h.01M17 12h.01M10 12h4"
          stroke-linecap="round"
        />
      </svg>
    </div>

    <div class="min-w-0 flex-1 py-0.5">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <!-- Редкость — бейджем возле фото (решение 28.12), не текстом в описании. -->
        <RarityBadge :value="rarity ?? null" />
        <span
          v-if="number"
          class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-sm font-bold tracking-wide text-slate-800 dark:bg-slate-800 dark:text-slate-100"
        >
          {{ number }}
        </span>
        <span
          class="rounded-lg px-2 py-0.5 text-xs font-medium"
          :class="STATUS_CLASSES[status]"
        >
          {{ $t(`statuses.${status}`) }}
        </span>
      </div>

      <p
        v-if="title"
        class="mt-1 line-clamp-2 text-sm leading-snug text-slate-700 dark:text-slate-300"
      >
        {{ title }}
      </p>
      <p
        v-if="comment"
        class="mt-0.5 line-clamp-2 text-xs text-slate-500 dark:text-slate-400"
      >
        {{ comment }}
      </p>
      <PriceTag
        v-if="priceRub != null"
        :price-rub="priceRub"
        class="mt-1 inline-flex"
      />
    </div>
  </component>
</template>
