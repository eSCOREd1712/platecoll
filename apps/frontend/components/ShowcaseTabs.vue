<script setup lang="ts">
import InstanceCard from '~/components/InstanceCard.vue';

/**
 * ShowcaseTabs — разделы витрины типа «у кого есть / хотят / продают»
 * (задача 11, AC «витрина показывает owners/want/sale»). Данные — из
 * GET /catalog/types/:slug → showcase {owners, want, sale} (агрегат бэкенда,
 * без N+1; уникальность владельцев гарантирована сервисом).
 */
interface ShowcaseUser {
  userId: number;
  login: string | null;
}
interface ShowcaseSaleItem {
  instanceId: number;
  userId: number;
  login: string | null;
  priceRub: number | null;
}
interface ShowcaseData {
  ownersCount: number;
  owners: ShowcaseUser[];
  want: ShowcaseUser[];
  sale: ShowcaseSaleItem[];
}

const props = defineProps<{ showcase: ShowcaseData }>();

const activeTab = ref<'owners' | 'want' | 'sale'>('owners');

const TABS = [
  { key: 'owners' as const, labelKey: 'showcase.owners' },
  { key: 'want' as const, labelKey: 'showcase.want' },
  { key: 'sale' as const, labelKey: 'showcase.sale' },
] as const;

function tabCount(key: 'owners' | 'want' | 'sale'): number {
  return props.showcase[key].length;
}
</script>

<template>
  <div>
    <div
      class="flex gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1 dark:border-slate-700 dark:bg-slate-900"
      role="tablist"
    >
      <button
        v-for="tab in TABS"
        :key="tab.key"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab.key"
        class="flex-1 rounded-lg px-3 py-2 text-sm font-medium transition"
        :class="
          activeTab === tab.key
            ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
            : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
        "
        @click="activeTab = tab.key"
      >
        {{ $t(tab.labelKey) }}
        <span class="ml-1 text-xs opacity-70">({{ tabCount(tab.key) }})</span>
      </button>
    </div>

    <!-- Панели рендерятся ВСЕГДА (v-show, не v-if): весь контент витрины
         присутствует в SSR-HTML (SEO + e2e-проверка разделов без кликов). -->

    <!-- Владельцы: ссылки на публичный профиль пользователя. -->
    <div
      v-show="activeTab === 'owners'"
      class="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      <p
        v-if="showcase.owners.length === 0"
        class="col-span-full rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ $t('showcase.empty') }}
      </p>
      <NuxtLinkLocale
        v-for="user in showcase.owners"
        :key="user.userId"
        :to="`/users/${user.userId}`"
        class="surface-card flex items-center gap-3 p-3 transition hover:border-brand-500/60 hover:shadow-soft"
      >
        <span
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700 dark:bg-brand-600/20 dark:text-brand-400"
          aria-hidden="true"
        >
          {{ (user.login || `#${user.userId}`).charAt(0).toUpperCase() }}
        </span>
        <span class="truncate text-sm font-medium text-slate-950 dark:text-white">
          {{ user.login || $t('showcase.userFallback', { id: user.userId }) }}
        </span>
      </NuxtLinkLocale>
    </div>

    <!-- Хотят купить: те же ссылки на профили. -->
    <div
      v-show="activeTab === 'want'"
      class="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      <p
        v-if="showcase.want.length === 0"
        class="col-span-full rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ $t('showcase.empty') }}
      </p>
      <NuxtLinkLocale
        v-for="user in showcase.want"
        :key="user.userId"
        :to="`/users/${user.userId}`"
        class="surface-card flex items-center gap-3 p-3 transition hover:border-brand-500/60 hover:shadow-soft"
      >
        <span
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700 dark:bg-brand-600/20 dark:text-brand-400"
          aria-hidden="true"
        >
          {{ (user.login || `#${user.userId}`).charAt(0).toUpperCase() }}
        </span>
        <span class="truncate text-sm font-medium text-slate-950 dark:text-white">
          {{ user.login || $t('showcase.userFallback', { id: user.userId }) }}
        </span>
      </NuxtLinkLocale>
    </div>

    <!-- Продажи: экземпляр + цена (PriceTag: RUB + USD/EUR по rates/current). -->
    <div
      v-show="activeTab === 'sale'"
      class="mt-4 grid grid-cols-1 gap-2 lg:grid-cols-2"
    >
      <p
        v-if="showcase.sale.length === 0"
        class="col-span-full rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
      >
        {{ $t('showcase.empty') }}
      </p>
      <InstanceCard
        v-for="item in showcase.sale"
        :key="item.instanceId"
        :user-id="item.userId"
        :login="item.login"
        :price-rub="item.priceRub"
        status="for_sale"
      />
    </div>
  </div>
</template>