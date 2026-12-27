<script setup lang="ts">
import { useApi } from '~/composables/useApi';
import { useAuth } from '~/composables/useAuth';

/**
 * /me/force-password — принудительная смена пароля после сброса админом
 * (фича «сброс пароля админом + принудительная смена»). Текущий пароль здесь —
 * ВРЕМЕННЫЙ из письма на email. После успешной смены backend инкрементит
 * tokenVersion: инвалидируются все токены, включая текущий, поэтому юзер
 * разлогинивается и входит заново уже новым паролем (lead'ом ведём на /login).
 * Страница под /me/** → routeRule no-store + middleware auth.
 */
definePageMeta({ middleware: ['auth'] });

const api = useApi();
const { logout } = useAuth();

const form = ref({ currentPassword: '', newPassword: '', confirmPassword: '' });
const error = ref<string | null>(null);
const saving = ref(false);

const submit = async () => {
  error.value = null;
  if (!form.value.currentPassword || !form.value.newPassword || !form.value.confirmPassword) {
    error.value = 'Заполните все поля';
    return;
  }
  if (form.value.newPassword.length < 4) {
    error.value = 'Новый пароль должен содержать минимум 4 символа';
    return;
  }
  if (form.value.newPassword !== form.value.confirmPassword) {
    error.value = 'Новые пароли не совпадают';
    return;
  }
  saving.value = true;
  try {
    await api.request('/auth/password', {
      method: 'PATCH',
      body: {
        currentPassword: form.value.currentPassword,
        newPassword: form.value.newPassword,
      },
    });
    // Успешная смена при mustChangePassword → токен тоже отозван: чистый выход
    // (logout чистит cookie и ведёт на /login), вход заново — новым паролем.
    await logout();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сменить пароль';
  } finally {
    saving.value = false;
  }
};
</script>

<template>
  <div class="flex min-h-[calc(100vh-8rem)] items-center justify-center py-6 sm:py-10">
    <div class="w-full max-w-md">
      <div class="surface-card p-8">
        <div class="mb-8 text-center">
          <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
            Смена пароля
          </h1>
          <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Администратор сбросил ваш пароль. Введите временный пароль из письма
            и задайте новый — после смены потребуется войти заново.
          </p>
        </div>

        <form
          class="space-y-5"
          @submit.prevent="submit"
        >
          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Временный пароль (из письма)</label>
            <input
              v-model="form.currentPassword"
              type="password"
              class="input-base"
              autocomplete="current-password"
              placeholder="••••••••"
            >
          </div>

          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Новый пароль</label>
            <input
              v-model="form.newPassword"
              type="password"
              class="input-base"
              autocomplete="new-password"
              placeholder="Минимум 4 символа"
            >
          </div>

          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Повторите новый пароль</label>
            <input
              v-model="form.confirmPassword"
              type="password"
              class="input-base"
              autocomplete="new-password"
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
            :disabled="saving"
            class="btn-primary w-full"
          >
            <span v-if="saving">Сохранение...</span>
            <span v-else>Сменить пароль</span>
          </button>
        </form>
      </div>
    </div>
  </div>
</template>