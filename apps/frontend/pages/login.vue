<script setup lang="ts">
import { useAuth } from '~/composables/useAuth';
import { useBranding } from '~/composables/useBranding';

// /login — гостевая страница: если уже авторизован, редирект в /admin.
definePageMeta({ middleware: ['guest'] });

const { login, loading, error, mustChangePassword } = useAuth();
const { title } = useBranding();

// Фирменный двухцветный бренд (как в шапке): «Plate» bold + «coll» violet.
const brandParts = computed(() => {
  const m = title.value.match(/^(Plate)(.+)$/);
  return m ? [m[1], m[2]] : null;
});

const loginForm = ref({ login: '', password: '' });

// Возврат на страницу, откуда просили вход (?redirect=... — vitrina действия
// гостя просят авторизацию при попытке взаимодействия). Только внутренние пути.
const route = useRoute();
const redirectTarget = computed(() => {
  const r = route.query.redirect;
  return typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') ? r : null;
});

const submit = async () => {
  if (!loginForm.value.login || !loginForm.value.password) return;
  const ok = await login(loginForm.value);
  if (ok) {
    // После сброса пароля админом backend отвечает mustChangePassword=true —
    // юзера ведём на принудительную смену (старый пароль = временный из письма).
    if (mustChangePassword.value) {
      await navigateTo('/me/force-password');
      return;
    }
    await navigateTo(redirectTarget.value ?? '/admin');
  }
};
</script>

<template>
  <div class="flex min-h-[calc(100vh-8rem)] items-center justify-center py-6 sm:py-10">
    <div class="w-full max-w-md">
      <div class="surface-card p-8">
        <div class="mb-8 text-center">
          <div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center overflow-hidden rounded-2xl bg-white shadow-soft ring-1 ring-slate-200/70 dark:bg-slate-900 dark:ring-slate-700">
            <img
              src="/logo-icon.svg"
              alt="Platecoll"
              class="h-9 w-9"
            >
          </div>
          <h1 class="brand-mark text-2xl font-semibold leading-none text-slate-950 dark:text-white">
            <template v-if="brandParts">
              <span class="font-bold">{{ brandParts[0] }}</span><span class="font-normal text-violet-600 dark:text-violet-400">{{ brandParts[1] }}</span>
            </template>
            <template v-else>
              {{ title }}
            </template>
          </h1>
        </div>

        <form
          class="space-y-5"
          @submit.prevent="submit"
        >
          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">{{ $t('auth.login') }}</label>
            <input
              v-model="loginForm.login"
              type="text"
              class="input-base"
              placeholder="admin"
            >
          </div>

          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">{{ $t('auth.password') }}</label>
            <input
              v-model="loginForm.password"
              type="password"
              class="input-base"
              placeholder="••••••••"
            >
          </div>

          <div
            v-if="error"
            class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
          >
            {{ error }}
          </div>

          <button
            type="submit"
            :disabled="loading"
            class="btn-primary w-full"
          >
            <span
              v-if="loading"
              class="inline-flex items-center"
            >
              <svg
                class="-ml-1 mr-2 h-4 w-4 animate-spin text-white"
                xmlns="http://www.w3.org/2000/svg"
                fill="none"
                viewBox="0 0 24 24"
              ><circle
                class="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                stroke-width="4"
              /><path
                class="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
              /></svg>
              {{ $t('auth.submitting') }}
            </span>
            <span v-else>{{ $t('nav.login') }}</span>
          </button>
        </form>

        <div class="mt-6 text-center">
          <NuxtLinkLocale
            to="/"
            class="text-sm text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
          >
            ← Вернуться на главную
          </NuxtLinkLocale>
        </div>
      </div>
    </div>
  </div>
</template>