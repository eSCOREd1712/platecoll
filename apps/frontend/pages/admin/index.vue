<script setup lang="ts">
import { useApi } from '~/composables/useApi';
import { useAuth } from '~/composables/useAuth';

definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

interface PublicUser {
  id: number;
  login: string;
  /** GET /users отдаёт поле email (Omit<UserEntity,'passwordHash'>) — предзаполнение формы правки. */
  email: string | null;
  role: 'admin' | 'user';
  createdAt: string;
  updatedAt: string;
}
interface CreateUserRequest { login: string; email?: string; password: string; role?: 'admin' | 'user'; }
interface UpdateUserRequest { login?: string; email?: string; password?: string; role?: 'admin' | 'user'; }

const api = useApi();
const { user: currentUser } = useAuth();

const users = ref<PublicUser[]>([]);
const loading = ref(true);
const error = ref<string | null>(null);
const showForm = ref(false);
const editingId = ref<number | null>(null);
const form = ref<CreateUserRequest>({ login: '', email: '', password: '', role: 'user' });
const formError = ref<string | null>(null);
const saving = ref(false);
const deletingId = ref<number | null>(null);
/** Юзер в модалке подтверждения удаления (вместо window.confirm). */
const deleteTarget = ref<PublicUser | null>(null);

/**
 * Состояние секции «Сбросить пароль» в модалке редактирования (фича
 * «сброс пароля админом»): без поля ввода — backend сам генерирует временный
 * пароль и шлёт его на email юзера. Сбрасывается при открытии/закрытии модалки.
 */
const resetBusy = ref(false);
const resetDone = ref(false);
const resetError = ref<string | null>(null);

const clearResetState = () => {
  resetBusy.value = false;
  resetDone.value = false;
  resetError.value = null;
};

const isEditMode = computed(() => editingId.value !== null);

const loadUsers = async () => {
  loading.value = true;
  error.value = null;
  try {
    users.value = await api.request<PublicUser[]>('/users');
  } catch (e: any) {
    error.value = 'Не удалось загрузить пользователей';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

const resetForm = () => {
  form.value = { login: '', email: '', password: '', role: 'user' };
  editingId.value = null;
  formError.value = null;
  showForm.value = false;
  clearResetState();
};

/** Открытие модалки создания (чистая форма). */
const openCreate = () => {
  resetForm();
  showForm.value = true;
};

const handleEdit = (u: PublicUser) => {
  editingId.value = u.id;
  // Предзаполняем логин и email из списка (GET /users); пароль — пустой («не менять»). 
  form.value = { login: u.login, email: u.email ?? '', password: '', role: u.role };
  formError.value = null;
  clearResetState();
  showForm.value = true;
};

/** Сброс пароля юзера открытой модалки: POST без тела (временный пароль — на email юзера). */
const submitReset = async () => {
  if (!editingId.value || resetBusy.value) return;
  resetBusy.value = true;
  resetDone.value = false;
  resetError.value = null;
  try {
    await api.request(`/users/${editingId.value}/reset-password`, { method: 'POST' });
    resetDone.value = true;
  } catch (e: any) {
    resetError.value = e?.data?.message || 'Ошибка сброса пароля';
  } finally {
    resetBusy.value = false;
  }
};

const submit = async () => {
  formError.value = null;
  if (!form.value.login) { formError.value = 'Заполните логин'; return; }
  if (!isEditMode.value && !form.value.password) { formError.value = 'Заполните пароль'; return; }
  // Задача 07: email обязателен при создании (по нему шлётся письмо активации).
  if (!isEditMode.value && !form.value.email) { formError.value = 'Заполните email'; return; }
  saving.value = true;
  try {
    if (isEditMode.value) {
      const updateData: UpdateUserRequest = { login: form.value.login, role: form.value.role };
      if (form.value.email) updateData.email = form.value.email;
      if (form.value.password) updateData.password = form.value.password;
      await api.request(`/users/${editingId.value}`, { method: 'PATCH', body: updateData });
    } else {
      await api.request('/users', { method: 'POST', body: form.value });
    }
    resetForm();
    await loadUsers();
  } catch (e: any) {
    formError.value = e?.data?.message || (isEditMode.value ? 'Ошибка обновления' : 'Ошибка создания пользователя');
  } finally {
    saving.value = false;
  }
};

/** Клик «Удалить» в таблице → модалка подтверждения (вместо window.confirm). */
const askDelete = (u: PublicUser) => {
  deleteTarget.value = u;
};

const confirmDelete = async () => {
  if (!deleteTarget.value) return;
  const id = deleteTarget.value.id;
  deleteTarget.value = null;
  deletingId.value = id;
  try {
    await api.request(`/users/${id}`, { method: 'DELETE' });
    await loadUsers();
  } catch (e: any) {
    error.value = 'Ошибка удаления пользователя';
    console.error(e);
  } finally {
    deletingId.value = null;
  }
};

// Escape закрывает модалки (приоритет — подтверждение удаления).
const escapeHandler = (e: KeyboardEvent) => {
  if (e.key !== 'Escape') return;
  if (deleteTarget.value) { deleteTarget.value = null; return; }
  if (showForm.value) resetForm();
};
const anyModalOpen = computed(() => showForm.value || deleteTarget.value !== null);
watch(anyModalOpen, (open) => {
  if (typeof window === 'undefined') return; // SSR
  if (open) window.addEventListener('keydown', escapeHandler);
  else window.removeEventListener('keydown', escapeHandler);
});
onUnmounted(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', escapeHandler);
});

const isOwn = (u: PublicUser) => currentUser.value?.id === u.id;

// Первичная загрузка (SSR + клиент) через useAsyncData — данные в HTML с сервера.
const { data: usersData, pending } = await useAsyncData<PublicUser[]>(
  'admin-users',
  () => api.request<PublicUser[]>('/users'),
);
// Синхронизируем users из данных useAsyncData.
watchEffect(() => {
  if (usersData.value) users.value = usersData.value;
});
// Синхронизируем loading из pending. ВАЖНО: watch регистрируется ПОСЛЕ await —
// к этому моменту pending уже false, поэтому берём текущее значение (immediate)
// и включаем immediate, чтобы последующие запросы корректно тогглили loading.
loading.value = pending.value;
watch(pending, (p) => { loading.value = p; }, { immediate: true });
</script>

<template>
  <div class="space-y-6">
    <div class="flex items-center justify-between">
      <div>
        <h2 class="text-2xl font-semibold tracking-tight text-slate-950 dark:text-white">
          Пользователи
        </h2>
        <p class="mt-1 text-sm text-slate-700 dark:text-slate-300">
          Управление доступом к системе
        </p>
      </div>
      <!-- Скрыта при открытой модалке создания/правки: иначе getByRole('button', { name: 'Создать' })
           в e2e матчит и её («Создать пользователя») одновременно с кнопкой формы. -->
      <button
        v-if="!showForm"
        class="btn-primary"
        @click="openCreate"
      >
        <svg
          class="-ml-1 mr-2 h-4 w-4"
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        ><path
          stroke-linecap="round"
          stroke-linejoin="round"
          stroke-width="2"
          d="M12 4v16m8-8H4"
        /></svg>
        Создать пользователя
      </button>
    </div>

    <!-- Модалка создания/редактирования: фон по клику закрывает, Esc и крестик — тоже. -->
    <div
      v-if="showForm"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      @click.self="resetForm"
    >
      <div
        class="surface-card max-h-[90vh] w-full max-w-xl overflow-y-auto p-6"
        role="dialog"
        aria-modal="true"
      >
        <div class="flex items-start justify-between">
          <h3 class="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {{ isEditMode ? `Редактирование пользователя #${editingId}` : 'Новый пользователь' }}
          </h3>
          <button
            class="-mr-2 -mt-2 rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="Закрыть"
            @click="resetForm"
          >
            <svg
              class="h-5 w-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            ><path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M6 18L18 6M6 6l12 12"
            /></svg>
          </button>
        </div>
        <div class="mt-4 grid gap-4 md:max-w-xl md:grid-cols-2">
          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Логин</label>
            <input
              v-model="form.login"
              type="text"
              class="input-base"
              placeholder="username"
            >
          </div>
          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Email</label>
            <input
              v-model="form.email"
              type="email"
              class="input-base"
              placeholder="user@example.com"
            >
          </div>
          <div>
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">
              Пароль
              <span
                v-if="isEditMode"
                class="ml-1 font-normal text-slate-400 dark:text-slate-500"
              >(пусто — не менять)</span>
            </label>
            <input
              v-model="form.password"
              type="password"
              class="input-base"
              placeholder="Минимум 4 символа"
            >
          </div>
          <div class="md:col-span-2">
            <label class="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-300">Роль</label>
            <select
              v-model="form.role"
              class="input-base"
            >
              <option value="user">
                Пользователь
              </option>
              <option value="admin">
                Администратор
              </option>
            </select>
          </div>
          <!-- Сброс пароля админом (без поля ввода): backend сам генерирует
               временный пароль и отправляет его на email юзера. -->
          <div
            v-if="isEditMode"
            class="md:col-span-2 rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-900/40"
          >
            <p class="text-sm font-medium text-slate-700 dark:text-slate-300">
              Сброс пароля
            </p>
            <p class="mt-1 text-xs text-slate-700 dark:text-slate-300">
              Временный пароль будет отправлен на email пользователя.
              Пользователь будет разлогинен и при входе должен будет придумать новый пароль.
            </p>
            <button
              type="button"
              :disabled="resetBusy"
              class="btn-secondary mt-3"
              @click="submitReset"
            >
              <span v-if="resetBusy">Отправка...</span>
              <span v-else>Сбросить пароль</span>
            </button>
            <p
              v-if="resetDone"
              class="mt-2 text-xs text-green-700 dark:text-green-300"
            >
              Готово: письмо с временным паролем отправлено пользователю.
            </p>
            <p
              v-else-if="resetError"
              class="mt-2 text-xs text-red-700 dark:text-red-300"
            >
              {{ resetError }}
            </p>
          </div>
        </div>
        <div
          v-if="formError"
          class="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
        >
          {{ formError }}
        </div>
        <div class="mt-4 flex justify-end gap-3">
          <button
            class="btn-secondary"
            @click="resetForm"
          >
            Отмена
          </button>
          <button
            :disabled="saving"
            class="btn-primary"
            @click="submit"
          >
            <span
              v-if="saving"
              class="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white"
            />
            {{ saving ? (isEditMode ? 'Сохранение...' : 'Создание...') : (isEditMode ? 'Сохранить' : 'Создать') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Модалка подтверждения удаления. -->
    <div
      v-if="deleteTarget"
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      @click.self="deleteTarget = null"
    >
      <div
        class="surface-card w-full max-w-md p-6"
        role="dialog"
        aria-modal="true"
      >
        <div class="flex items-start justify-between">
          <h3 class="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Удаление пользователя
          </h3>
          <button
            class="-mr-2 -mt-2 rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="Закрыть"
            @click="deleteTarget = null"
          >
            <svg
              class="h-5 w-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            ><path
              stroke-linecap="round"
              stroke-linejoin="round"
              stroke-width="2"
              d="M6 18L18 6M6 6l12 12"
            /></svg>
          </button>
        </div>
        <p class="mt-3 text-sm text-slate-600 dark:text-slate-300">
          Удалить пользователя <span class="font-medium">{{ deleteTarget.login }}</span>? Действие необратимо.
        </p>
        <div class="mt-5 flex justify-end gap-3">
          <button
            class="btn-secondary"
            @click="deleteTarget = null"
          >
            Отмена
          </button>
          <button
            :disabled="deletingId !== null"
            class="inline-flex items-center justify-center rounded-xl bg-red-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            @click="confirmDelete"
          >
            <span
              v-if="deletingId !== null"
              class="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white"
            />
            Удалить
          </button>
        </div>
      </div>
    </div>

    <div
      v-if="error && !showForm"
      class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <div
      v-if="loading"
      class="surface-card flex min-h-[200px] items-center justify-center"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <div
      v-else
      class="surface-card overflow-hidden"
    >
      <table
        v-if="users.length > 0"
        class="w-full"
      >
        <thead>
          <tr class="border-b border-slate-200 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-900/50">
            <th class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-700 dark:text-slate-300">
              ID
            </th>
            <th class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Логин
            </th>
            <th class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Роль
            </th>
            <th class="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Создан
            </th>
            <th class="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-700 dark:text-slate-300">
              Действия
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-200 dark:divide-slate-800">
          <tr
            v-for="u in users"
            :key="u.id"
            class="transition hover:bg-slate-50 dark:hover:bg-slate-900/60"
          >
            <td class="whitespace-nowrap px-6 py-4 text-sm text-slate-700 dark:text-slate-300">
              #{{ u.id }}
            </td>
            <td class="whitespace-nowrap px-6 py-4 text-sm font-medium text-slate-900 dark:text-white">
              {{ u.login }}
            </td>
            <td class="whitespace-nowrap px-6 py-4 text-sm">
              <span
                class="rounded-full px-2.5 py-1 text-xs font-medium"
                :class="u.role === 'admin' ? 'bg-purple-100 text-purple-800 dark:bg-purple-950/40 dark:text-purple-200' : 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-200'"
              >
                {{ u.role === 'admin' ? 'Админ' : 'Пользователь' }}
              </span>
            </td>
            <td class="whitespace-nowrap px-6 py-4 text-sm text-slate-700 dark:text-slate-300">
              {{ new Date(u.createdAt).toLocaleDateString('ru-RU') }}
            </td>
            <td class="whitespace-nowrap px-6 py-4 text-right text-sm space-x-3">
              <button
                class="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
                @click="handleEdit(u)"
              >
                Редактировать
              </button>
              <button
                v-if="!isOwn(u)"
                :disabled="deletingId === u.id"
                class="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
                @click="askDelete(u)"
              >
                <span
                  v-if="deletingId === u.id"
                  class="inline-block h-4 w-4 animate-spin rounded-full border-2 border-red-300 border-t-red-600"
                />
                <span v-else>Удалить</span>
              </button>
              <span
                v-if="isOwn(u)"
                class="text-xs text-slate-400 dark:text-slate-500"
              >(вы)</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div
        v-else
        class="flex flex-col items-center justify-center px-6 py-12 text-center"
      >
        <p class="text-sm text-slate-700 dark:text-slate-300">
          Пользователей пока нет. Создайте первого!
        </p>
      </div>
    </div>
  </div>
</template>