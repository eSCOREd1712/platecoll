<script setup lang="ts">
/**
 * /register (задача 11): публичная регистрация по email (POST /auth/register,
 * задача 07). Пароль минимум 8 символов (RegisterDto), никнейм опционален.
 * После отправки — состояние «письмо со ссылкой активации отправлено»;
 * активация: /activate/<token> из письма. Гостевая страница (middleware guest).
 */
definePageMeta({ middleware: ['guest'] });

const { t } = useI18n();

const form = ref({ email: '', password: '', login: '' });
const loading = ref(false);
const error = ref<string | null>(null);
const done = ref(false);

async function submit(): Promise<void> {
  if (loading.value) return;
  loading.value = true;
  error.value = null;
  try {
    const body: Record<string, string> = {
      email: form.value.email,
      password: form.value.password,
    };
    if (form.value.login.trim()) body.login = form.value.login.trim();
    await useApi().request('/auth/register', { method: 'POST', body });
    done.value = true;
  } catch (e: any) {
    error.value = e?.data?.message || t('register.errorGeneric');
  } finally {
    loading.value = false;
  }
}

useHead({ title: () => t('register.title') });
</script>

<template>
  <div class="flex min-h-[calc(100vh-8rem)] items-center justify-center px-4 py-6 sm:py-10">
    <div class="w-full max-w-md">
      <div class="surface-card p-8">
        <template v-if="done">
          <div class="text-center">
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
              {{ $t('register.success') }}
            </h1>
            <NuxtLinkLocale
              to="/login"
              class="btn-primary mt-6 inline-block"
            >
              {{ $t('nav.login') }}
            </NuxtLinkLocale>
          </div>
        </template>

        <template v-else>
          <div class="mb-8 text-center">
            <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ $t('register.title') }}
            </h1>
            <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">
              {{ $t('register.subtitle') }}
            </p>
          </div>

          <form
            class="space-y-5"
            @submit.prevent="submit"
          >
            <div>
              <label
                for="register-email"
                class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                {{ $t('register.email') }}
              </label>
              <input
                id="register-email"
                v-model="form.email"
                type="email"
                required
                autocomplete="email"
                class="input-base"
                placeholder="you@example.com"
              >
            </div>

            <div>
              <label
                for="register-password"
                class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                {{ $t('register.password') }}
              </label>
              <input
                id="register-password"
                v-model="form.password"
                type="password"
                required
                minlength="8"
                maxlength="72"
                autocomplete="new-password"
                class="input-base"
                placeholder="••••••••"
              >
              <p class="mt-1 text-xs text-slate-400 dark:text-slate-500">
                {{ $t('register.passwordHint') }}
              </p>
            </div>

            <div>
              <label
                for="register-login"
                class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                {{ $t('register.login') }}
              </label>
              <input
                id="register-login"
                v-model="form.login"
                type="text"
                class="input-base"
                placeholder="ivan"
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
              <span v-if="loading">{{ $t('register.submitting') }}</span>
              <span v-else>{{ $t('register.submit') }}</span>
            </button>
          </form>

          <div class="mt-6 space-y-2 text-center text-sm">
            <p>
              <NuxtLinkLocale
                to="/login"
                class="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300"
              >
                {{ $t('register.haveAccount') }}
              </NuxtLinkLocale>
            </p>
            <p>
              <NuxtLinkLocale
                to="/"
                class="text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
              >
                {{ $t('register.backHome') }}
              </NuxtLinkLocale>
            </p>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>