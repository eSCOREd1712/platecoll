<script setup lang="ts">
import ProfileInstanceCard from '~/components/ProfileInstanceCard.vue';
import { useApi } from '~/composables/useApi';
import { useAuth } from '~/composables/useAuth';

/**
 * /users/:id — публичный профиль (задача 11): GET /users/:id (ник/about/аватар,
 * БЕЗ email) + коллекция GET /collections?userId= (counts + экземпляры).
 * Приватность: если login === email, бэкенд не отдаёт login — фолбэк «#id».
 */
const route = useRoute();
const { t, locale } = useI18n();
const api = useApi();
const { isAuthenticated, user: me } = useAuth();

interface UserProfile {
  id: number;
  login?: string;
  avatarFileId: number | null;
  about: string | null;
  createdAt: string;
}

interface TypeInfo {
  id: number;
  slug: string;
  region: string | null;
  rarity: number | null;
  category: string | null;
  country: string | null;
  fromYear: number | null;
  toYear: number | null;
  categoryId: number | null;
  countryId: number | null;
}

interface CollectionItem {
  id: number;
  plateTypeId: number;
  number: string;
  status: 'in_collection' | 'want' | 'for_exchange' | 'for_sale';
  priceRub: number | null;
  comment: string | null;
  /** fileKey фото экземпляра — публичный стрим /api/files/public-stream (задача 22). */
  photoKeys: string[];
  type: TypeInfo | null;
}

interface CollectionView {
  userId: number;
  counts: Record<string, number>;
  total: number;
  items: CollectionItem[];
}

const userId = computed(() => String(route.params.id ?? ''));

const { data, error } = await useAsyncData<{ profile: UserProfile; collection: CollectionView } | null>(
  `user-${userId.value}`,
  async () => {
    const api = useApi();
    const [profile, collection] = await Promise.all([
      api.request<UserProfile>(`/users/${encodeURIComponent(userId.value)}`),
      api.request<CollectionView>('/collections', { params: { userId: userId.value } }),
    ]);
    return { profile, collection };
  },
  {
    default: () => null,
    // Фикс 28.12: компонент переиспользуется при смене :id (клиентская навигация
    // между профилями) — без watch данные и форма оставались от прошлого профиля,
    // и отправка шла на неверного получателя («Нельзя отправить сообщение самому себе»).
    watch: [userId],
  },
);

const displayName = computed(() => {
  const p = data.value?.profile;
  if (!p) return '';
  return p.login || t('users.profileFallback', { id: p.id });
});

const joinedDate = computed(() => {
  const p = data.value?.profile;
  if (!p?.createdAt) return '';
  return new Date(p.createdAt).toLocaleDateString(
    locale.value === 'en' ? 'en-US' : 'ru-RU',
  );
});

// Просматриваю свой профиль (залогинен как этот же юзер) → показать возврат в ЛК.
const isOwnProfile = computed(() => {
  const myId = me.value?.id != null ? String(me.value.id) : null;
  return Boolean(myId && myId === userId.value);
});

const STATUS_KEYS = ['in_collection', 'want', 'for_exchange', 'for_sale'] as const;

// ── Витрина (28.12): группировка по статусам + подписи страна·категория·годы ──
// Секции только с непустыми статусами; порядок фиксированный.
const groups = computed(() => {
  const items = data.value?.collection.items ?? [];
  return STATUS_KEYS
    .map((key) => ({ key, items: items.filter((i) => i.status === key) }))
    .filter((g) => g.items.length > 0);
});

// EN-названия страны/категории — из публичного /api/i18n/content (нет перевода →
// падаем на RU-название из payload). RU-локаль — без запроса.
const localized = ref<Record<string, string>>({});
watch([data, locale], async () => {
  if (locale.value !== 'en') {
    localized.value = {};
    return;
  }
  const items = data.value?.collection.items ?? [];
  const profileId = data.value?.profile.id ?? null;
  const countryIds = [...new Set(items.map((i) => i.type?.countryId).filter((x): x is number => x != null))];
  const catIds = [...new Set(items.map((i) => i.type?.categoryId).filter((x): x is number => x != null))];
  if (countryIds.length === 0 && catIds.length === 0 && profileId == null) {
    localized.value = {};
    return;
  }
  try {
    const [countries, cats, userAbout] = await Promise.all([
      countryIds.length
        ? api.request<{ translations: Record<string, string> }>('/i18n/content', {
            params: { entity: 'country', lang: 'en', ids: countryIds.join(',') },
          })
        : { translations: {} },
      catIds.length
        ? api.request<{ translations: Record<string, string> }>('/i18n/content', {
            params: { entity: 'type_category', lang: 'en', ids: catIds.join(',') },
          })
        : { translations: {} },
      // «О себе» — переводится автопереводчиком при сохранении профиля (28.12).
      profileId != null
        ? api.request<{ translations: Record<string, string> }>('/i18n/content', {
            params: { entity: 'user', lang: 'en', ids: String(profileId) },
          })
        : { translations: {} },
    ]);
    localized.value = { ...countries.translations, ...cats.translations, ...userAbout.translations };
  } catch {
    localized.value = {};
  }
}, { immediate: true });

// «О себе»: EN-перевод из /i18n/content (ставится в очередь при сохранении
// профиля), нет перевода → оригинальный текст автора.
const aboutText = computed<string | null>(() => {
  const p = data.value?.profile;
  if (!p) return null;
  const translated = localized.value[`user:${p.id}:about`];
  return translated || p.about || null;
});

const partsFor = (item: CollectionItem): string | null => {
  const ty = item.type;
  if (!ty) return null;
  const country = (ty.countryId != null && localized.value[`country:${ty.countryId}:name`]) || ty.country;
  const category = (ty.categoryId != null && localized.value[`type_category:${ty.categoryId}:name`]) || ty.category;
  const parts: string[] = [];
  if (country) parts.push(country);
  if (category) parts.push(category);
  const years = yearsOf(ty);
  if (years) parts.push(years);
  return parts.length ? parts.join(' · ') : null;
};

function yearsOf(ty: TypeInfo): string {
  if (ty.fromYear == null && ty.toYear == null) return '';
  // Один год (from===to) — без диапазона: «1964», а не «1964–1964».
  if (ty.fromYear != null && ty.fromYear === ty.toYear) return String(ty.fromYear);
  const start = ty.fromYear ?? '?';
  const end = ty.toYear ?? t('users.present');
  return `${start}–${end}`;
}

const photoUrlFor = (item: CollectionItem): string | null =>
  item.photoKeys.length
    ? `/api/files/public-stream?fileKey=${encodeURIComponent(item.photoKeys[0])}`
    : null;

// ── Написать пользователю (задача 12): POST /api/messages из его профиля ──
// Только для залогиненных и не на своём профиле; под ClientOnly ( SSR-HTML
// персональной страницы не должен зависеть от cookies гостя/владельца).
const canCompose = computed(
  () => isAuthenticated.value && !!me.value && String(me.value.id) !== userId.value,
);
const composing = ref(false);
const composeBody = ref('');
const composeSending = ref(false);
const composeError = ref<string | null>(null);
const composeOk = ref<string | null>(null);

const sendCompose = async () => {
  const body = composeBody.value.trim();
  if (!body) {
    composeError.value = t('me.enterText');
    return;
  }
  composeSending.value = true;
  composeError.value = null;
  composeOk.value = null;
  try {
    await api.request('/messages', {
      method: 'POST',
      body: { toUserId: Number(userId.value), body },
    });
    composeBody.value = '';
    composeOk.value = t('users.sentOk');
  } catch (e: any) {
    composeError.value = e?.data?.message || t('me.sendError');
  } finally {
    composeSending.value = false;
  }
};

useHead({
  title: () => (displayName.value ? `${displayName.value} — Platecoll` : t('users.collection')),
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <div
      v-if="error"
      class="rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ $t('common.loadError') }}
    </div>

    <div
      v-else-if="!data"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <template v-else>
      <!-- Шапка профиля. Аватар: public API не даёт fileKey по avatarFileId —
           инициалы вместо фото (см. комментарий в InstanceCard). -->
      <div class="surface-card flex items-center gap-4 p-6">
        <span
          class="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-brand-100 text-xl font-semibold text-brand-700 dark:bg-brand-600/20 dark:text-brand-400"
          aria-hidden="true"
        >
          {{ displayName.charAt(0).toUpperCase() }}
        </span>
        <div class="min-w-0">
          <h1 class="truncate text-2xl font-semibold text-slate-950 dark:text-white">
            {{ displayName }}
          </h1>
          <p
            v-if="joinedDate"
            class="mt-1 text-sm text-slate-700 dark:text-slate-300"
          >
            {{ $t('users.joined') }} {{ joinedDate }}
          </p>
          <!-- Владелец профиля: возврат в свой профиль ЛК (задача 12) -->
          <NuxtLinkLocale
            v-if="isOwnProfile"
            to="/me/profile"
            class="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:underline dark:text-brand-400"
          >
            ← {{ $t('nav.profile') }}
          </NuxtLinkLocale>
        </div>

        <!-- Кнопка «Написать» (задача 12): только залогиненным, не себе. -->
        <ClientOnly>
          <button
            v-if="canCompose"
            class="btn-secondary ml-auto shrink-0"
            @click="composing = !composing"
          >
            {{ composing ? $t('common.hide') : $t('users.write') }}
          </button>
        </ClientOnly>
      </div>

      <!-- Композер сообщения (задача 12, API задачи 08). -->
      <ClientOnly>
        <div
          v-if="canCompose && composing"
          class="surface-card mt-4 p-5"
        >
          <label
            for="compose-body"
            class="mb-2 block text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            Сообщение пользователю {{ displayName }} (до 2000 символов)
          </label>
          <textarea
            id="compose-body"
            v-model="composeBody"
            rows="3"
            maxlength="2000"
            class="input-base"
            :placeholder="$t('users.composePlaceholder')"
          />
          <div
            v-if="composeError"
            class="mt-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
          >
            {{ composeError }}
          </div>
          <div
            v-if="composeOk"
            class="mt-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
          >
            {{ composeOk }}
          </div>
          <div class="mt-3">
            <button
              class="btn-primary"
              :disabled="composeSending"
              @click="sendCompose"
            >
              {{ composeSending ? $t('common.sending') : $t('common.send') }}
            </button>
          </div>
        </div>
      </ClientOnly>

      <div class="mt-4 grid gap-4 lg:grid-cols-3">
        <!-- self-start: карточка не растягивается пустотой на высоту колонки коллекции. -->
        <div class="surface-card self-start p-6 lg:col-span-1">
          <h2 class="text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
            {{ $t('users.about') }}
          </h2>
          <p
            v-if="aboutText"
            class="mt-2 text-sm whitespace-pre-line text-slate-900 dark:text-slate-100"
          >
            {{ aboutText }}
          </p>
          <p
            v-else
            class="mt-2 text-sm text-slate-400 dark:text-slate-500"
          >
            {{ $t('users.noAbout') }}
          </p>
        </div>

        <!-- Коллекция: счётчики по статусам + экземпляры. -->
        <div class="lg:col-span-2">
          <h2 class="text-lg font-semibold text-slate-950 dark:text-white">
            {{ $t('users.collection') }}
            <span class="ml-1 text-sm font-normal text-slate-700 dark:text-slate-300">
              {{ data.collection.total }}
            </span>
          </h2>

          <div class="mt-3 flex flex-wrap gap-2">
            <span
              v-for="key in STATUS_KEYS"
              :key="key"
              class="shrink-0 whitespace-nowrap rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >
              {{ $t(`statuses.${key}`) }}: {{ data.collection.counts[key] ?? 0 }}
            </span>
          </div>

          <p
            v-if="data.collection.items.length === 0"
            class="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400"
          >
            {{ $t('users.collectionEmpty') }}
          </p>

          <!-- Витрина (28.12): секции по статусам (в коллекции / хочу / в обмен / продам). -->
          <section
            v-for="group in groups"
            v-else
            :key="group.key"
            class="mt-5"
            :aria-label="$t(`statuses.${group.key}`)"
          >
            <h3 class="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {{ $t(`statuses.${group.key}`) }}
              <span class="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-semibold normal-case text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {{ group.items.length }}
              </span>
            </h3>
            <div class="mt-2 grid grid-cols-1 gap-2 xl:grid-cols-2">
              <ProfileInstanceCard
                v-for="item in group.items"
                :key="item.id"
                :number="item.number"
                :status="item.status"
                :price-rub="item.priceRub"
                :comment="item.comment"
                :title="partsFor(item)"
                :photo-url="photoUrlFor(item)"
                :type-slug="item.type?.slug ?? null"
                :rarity="item.type?.rarity ?? null"
              />
            </div>
          </section>
        </div>
      </div>
    </template>
  </div>
</template>