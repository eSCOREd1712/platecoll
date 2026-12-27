<script setup lang="ts">
/**
 * /activate/:token (задача 11): подтверждение email по токену из письма
 * (GET /auth/activate/:token, задача 07; одноразовый: повтор → 409,
 * просрочен → 410, неизвестен → 404). После активации — ссылка на /login.
 *
 * Активация выполняется ТОЛЬКО на клиенте: GET side-effectful (консюмирует
 * токен), а SSR-рендер/краулеры не должны его сжигать. На сервере рендерится
 * нейтральное состояние «проверяем…».
 */
const route = useRoute();
const { t } = useI18n();
const api = useApi();

const status = ref<'checking' | 'ok' | 'error'>('checking');

onMounted(async () => {
  const token = String(route.params.token ?? '');
  if (!token) {
    status.value = 'error';
    return;
  }
  try {
    await api.request(`/auth/activate/${encodeURIComponent(token)}`);
    status.value = 'ok';
  } catch {
    status.value = 'error';
  }
});

useHead({ title: () => t('activate.checking') });
</script>

<template>
  <div class="flex min-h-[calc(100vh-8rem)] items-center justify-center px-4 py-6 sm:py-10">
    <div class="w-full max-w-md">
      <div class="surface-card p-8 text-center">
        <!-- checking: SSR-состояние (токен не консюмируется до client-mount). -->
        <template v-if="status === 'checking'">
          <div class="flex justify-center">
            <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
          </div>
          <p class="mt-4 text-sm text-slate-500 dark:text-slate-400">
            {{ $t('activate.checking') }}
          </p>
        </template>

        <template v-else-if="status === 'ok'">
          <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-600 dark:bg-emerald-900/40 dark:text-emerald-300">
            <svg
              class="h-7 w-7"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M4.5 12.75l6 6 9-13.5"
              />
            </svg>
          </div>
          <h1 class="text-xl font-semibold text-slate-950 dark:text-white">
            {{ $t('activate.success') }}
          </h1>
          <NuxtLinkLocale
            to="/login"
            class="btn-primary mt-6 inline-block"
          >
            {{ $t('activate.toLogin') }}
          </NuxtLinkLocale>
        </template>

        <template v-else>
          <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-300">
            <svg
              class="h-7 w-7"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </div>
          <h1 class="text-xl font-semibold text-slate-950 dark:text-white">
            {{ $t('activate.error') }}
          </h1>
          <NuxtLinkLocale
            to="/login"
            class="btn-secondary mt-6 inline-block"
          >
            {{ $t('activate.toLogin') }}
          </NuxtLinkLocale>
        </template>
      </div>
    </div>
  </div>
</template>