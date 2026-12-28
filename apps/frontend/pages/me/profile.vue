<script setup lang="ts">
import { useApi } from '~/composables/useApi';
const { t } = useI18n();
import { useAuth } from '~/composables/useAuth';
import MeNav from '~/components/MeNav.vue';

/**
 * /me/profile — профиль в ЛК (задача 12): аватар (upload через POST /api/files
 * → PATCH /users/:id {avatarFileId}) и «о себе» (PATCH /users/:id {about}).
 * Правка только своих profile-полей (права внутри UsersService.update:
 * role/password — только админу). Публичная страница — /users/:id.
 */
definePageMeta({ middleware: ['auth'] });

interface UserProfile {
  id: number;
  login?: string;
  avatarFileId: number | null;
  about: string | null;
  createdAt: string;
}

const api = useApi();
const { user } = useAuth();

const profile = ref<UserProfile | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

const aboutDraft = ref('');
const savingAbout = ref(false);
const aboutMsg = ref<string | null>(null);
const aboutError = ref<string | null>(null);

const avatarUrl = ref<string | null>(null);
const uploadingAvatar = ref(false);
const avatarError = ref<string | null>(null);
const avatarInput = ref<HTMLInputElement | null>(null);

const loadProfile = async () => {
  if (!user.value) return;
  loading.value = true;
  error.value = null;
  try {
    const p = await api.request<UserProfile>(`/users/${user.value.id}`);
    profile.value = p;
    aboutDraft.value = p.about ?? '';
    await resolveAvatar(p.avatarFileId);
  } catch (e) {
    error.value = t('me.profileLoadError');
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(loadProfile);

// Аватар: fileId → fileKey (/files/:id/meta) → стрим /api/files/stream (cookie).
const resolveAvatar = async (fileId: number | null) => {
  avatarUrl.value = null;
  if (fileId == null) return;
  try {
    const meta = await api.request<{ fileKey: string }>(`/files/${fileId}/meta`);
    avatarUrl.value = `/api/files/stream?fileKey=${encodeURIComponent(meta.fileKey)}`;
  } catch {
    // нет доступа к файлу — показываем заглушку с инициалом
  }
};

const saveAbout = async () => {
  if (!user.value) return;
  savingAbout.value = true;
  aboutMsg.value = null;
  aboutError.value = null;
  try {
    const updated = await api.request<UserProfile>(`/users/${user.value.id}`, {
      method: 'PATCH',
      body: { about: aboutDraft.value.trim() },
    });
    profile.value = updated;
    aboutMsg.value = t('common.saved');
  } catch (e: any) {
    aboutError.value = e?.data?.message || t('me.profileSaveError');
  } finally {
    savingAbout.value = false;
  }
};

const onAvatarPicked = async (e: Event) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || !user.value) return;
  uploadingAvatar.value = true;
  avatarError.value = null;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const up = await api.request<{ fileId: number }>('/files', { method: 'POST', body: fd });
    await api.request(`/users/${user.value.id}`, {
      method: 'PATCH',
      body: { avatarFileId: up.fileId },
    });
    await loadProfile();
  } catch (err: any) {
    avatarError.value = err?.data?.message || t('me.avatarError');
  } finally {
    uploadingAvatar.value = false;
  }
};

const joinedDate = computed(() => {
  if (!profile.value?.createdAt) return '';
  try {
    return new Date(profile.value.createdAt).toLocaleDateString('ru-RU');
  } catch {
    return '';
  }
});
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <MeNav active="profile" />

    <h1 class="mb-4 text-2xl font-semibold text-slate-950 dark:text-white">
      Профиль
    </h1>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <div
      v-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <div
      v-else-if="profile"
      class="grid gap-4 lg:grid-cols-3"
    >
      <!-- Аватар -->
      <div class="surface-card p-6 lg:col-span-1">
        <div class="flex items-center gap-4">
          <span
            v-if="avatarUrl"
            class="h-20 w-20 shrink-0 overflow-hidden rounded-full border border-slate-200 dark:border-slate-700"
          >
            <img
              :src="avatarUrl"
              :alt="$t('me.avatarAlt')"
              class="h-full w-full object-cover"
            >
          </span>
          <span
            v-else
            class="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-brand-100 text-2xl font-semibold text-brand-700 dark:bg-brand-600/20 dark:text-brand-400"
            aria-hidden="true"
          >
            {{ (profile.login || `#${profile.id}`).charAt(0).toUpperCase() }}
          </span>
          <div class="min-w-0">
            <p class="truncate text-lg font-semibold text-slate-950 dark:text-white">
              {{ profile.login || `Пользователь #${profile.id}` }}
            </p>
            <p
              v-if="joinedDate"
              class="text-sm text-slate-700 dark:text-slate-300"
            >
              На портале с {{ joinedDate }}
            </p>
          </div>
        </div>

        <div class="mt-4">
          <button
            class="btn-secondary w-full"
            :disabled="uploadingAvatar"
            @click="avatarInput?.click()"
          >
            {{ uploadingAvatar ? $t('common.uploading') : $t('me.uploadAvatar') }}
          </button>
          <input
            ref="avatarInput"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            class="hidden"
            @change="onAvatarPicked"
          >
          <p
            v-if="avatarError"
            class="mt-2 text-sm text-red-600 dark:text-red-300"
          >
            {{ avatarError }}
          </p>
          <p class="mt-2 text-xs text-slate-400 dark:text-slate-500">
            JPG/PNG/WEBP, до 10 МБ. Email не публикуется.
          </p>
        </div>

        <NuxtLink
          :to="`/users/${profile.id}`"
          class="mt-4 inline-block text-sm text-brand-700 hover:underline dark:text-brand-300"
        >
          Публичная страница профиля →
        </NuxtLink>
      </div>

      <!-- О себе -->
      <div class="surface-card p-6 lg:col-span-2">
        <label
          for="about-field"
          class="mb-2 block text-sm font-semibold text-slate-500 uppercase dark:text-slate-400"
        >
          О себе
        </label>
        <textarea
          id="about-field"
          v-model="aboutDraft"
          rows="8"
          maxlength="2000"
          class="input-base"
          :placeholder="$t('me.aboutPlaceholder')"
        />
        <div class="mt-3 flex items-center gap-3">
          <button
            class="btn-primary"
            :disabled="savingAbout"
            @click="saveAbout"
          >
            {{ savingAbout ? $t('common.saving') : $t('common.save') }}
          </button>
          <span
            v-if="aboutMsg"
            class="text-sm text-emerald-600 dark:text-emerald-400"
          >
            {{ aboutMsg }}
          </span>
          <span
            v-if="aboutError"
            class="text-sm text-red-600 dark:text-red-300"
          >
            {{ aboutError }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>