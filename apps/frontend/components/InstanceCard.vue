<script setup lang="ts">
/**
 * InstanceCard — карточка экземпляра коллекции (задача 11): владелец, номер,
 * статус, цена (для sale). Используется в ShowcaseTabs (sale) и на /users/:id.
 *
 * Аватар: shortcut — публичный API не отдаёт fileKey по avatarFileId
 * (GET /files/stream под JWT), поэтому вместо картинки — круглый бейдж с инициалом;
 * обновить на настоящее фото, когда появится публичная резолв-ссылка (задача 12/15).
 */
defineProps<{
  userId?: number;
  login?: string | null;
  number?: string | null;
  status?: 'in_collection' | 'want' | 'for_exchange' | 'for_sale' | null;
  priceRub?: number | null;
}>();

// Единая палитра статусов экземпляров (задача 15): в коллекции — синий,
// хочу — оранжевый, продам — зелёный, в обмен — серый.
// Синхронизировано со STATUS_BADGES в pages/me/collection.vue.
const STATUS_CLASSES: Record<string, string> = {
  in_collection: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
  want: 'bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300',
  for_sale: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  for_exchange: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};
</script>

<template>
  <div class="surface-card flex items-center gap-3 p-4">
    <!-- Инициал владельца вместо аватар-фото (см. comment выше). -->
    <span
      class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700 dark:bg-brand-600/20 dark:text-brand-400"
      aria-hidden="true"
    >
      {{ (login || `#${userId ?? '?'}`).charAt(0).toUpperCase() }}
    </span>

    <div class="min-w-0 flex-1">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <NuxtLinkLocale
          v-if="userId != null"
          :to="`/users/${userId}`"
          class="truncate text-sm font-medium text-slate-950 hover:text-brand-600 dark:text-white dark:hover:text-brand-400"
        >
          {{ login || $t('showcase.userFallback', { id: userId }) }}
        </NuxtLinkLocale>
        <span
          v-else
          class="truncate text-sm font-medium text-slate-950 dark:text-white"
        >
          {{ login || $t('showcase.userFallback', { id: userId }) }}
        </span>

        <span
          v-if="status"
          class="rounded-lg px-2 py-0.5 text-xs font-medium"
          :class="STATUS_CLASSES[status]"
        >
          {{ $t(`statuses.${status}`) }}
        </span>
      </div>

      <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          v-if="number"
          class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold tracking-wide text-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          {{ number }}
        </span>
        <PriceTag
          v-if="priceRub != null"
          :price-rub="priceRub"
        />
      </div>
    </div>
  </div>
</template>