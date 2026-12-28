<script setup lang="ts">
import { useApi } from '~/composables/useApi';
const { t } = useI18n();
import { useAuth } from '~/composables/useAuth';
import MeNav from '~/components/MeNav.vue';

/**
 * /me/messages — внутренние сообщения (задача 12, API задачи 08):
 * входящие/отправленные (GET /messages/incoming|outgoing), бейдж unread-count,
 * thread-переписка с ответом (GET /messages/thread/:userId + POST /messages).
 * Открытие thread помечает входящие прочитанными на сервере.
 */
definePageMeta({ middleware: ['auth'] });

interface Message {
  id: number;
  fromUserId: number;
  toUserId: number;
  body: string;
  plateTypeId: number | null;
  instanceId: number | null;
  readAt: string | null;
  createdAt: string;
}
interface UserBrief {
  id: number;
  login?: string;
}

const api = useApi();
const { user } = useAuth();

type Box = 'incoming' | 'outgoing';

const box = ref<Box>('incoming');
const items = ref<Message[]>([]);
const total = ref(0);
const loading = ref(true);
const error = ref<string | null>(null);
const unread = ref(0);

// id собеседника → отображаемое имя (публичный профиль /users/:id).
const peerNames = reactive<Record<number, string>>({});

// Открытый thread (null — вид списка).
const openPeer = ref<number | null>(null);
const thread = ref<Message[]>([]);
const threadLoading = ref(false);
const threadError = ref<string | null>(null);
const replyBody = ref('');
const sending = ref(false);
const sendError = ref<string | null>(null);

const PAGE = 50;

const peerName = (id: number): string => {
  if (user.value && id === user.value.id) return t('me.selfName');
  return peerNames[id] ?? `Пользователь #${id}`;
};

const ensurePeer = async (id: number) => {
  if (peerNames[id] !== undefined || (user.value && id === user.value.id)) return;
  try {
    const p = await api.request<UserBrief>(`/users/${id}`);
    peerNames[id] = p.login || `#${p.id}`;
  } catch {
    peerNames[id] = `#${id}`;
  }
};

const loadUnread = async () => {
  try {
    const res = await api.request<{ unread: number }>('/messages/unread-count');
    unread.value = res.unread;
  } catch {
    // счётчик необязателен для работы страницы
  }
};

const loadList = async () => {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.request<{ items: Message[]; total: number }>(
      `/messages/${box.value}`,
      { params: { limit: PAGE } },
    );
    items.value = res.items;
    total.value = res.total;
    const peerIds = [
      ...new Set(
        res.items.map((m) => (box.value === 'incoming' ? m.fromUserId : m.toUserId)),
      ),
    ];
    await Promise.all(peerIds.map(ensurePeer));
  } catch (e) {
    error.value = t('me.messagesLoadError');
    console.error(e);
  } finally {
    loading.value = false;
  }
};

const switchBox = (b: Box) => {
  if (box.value === b) return;
  box.value = b;
  openPeer.value = null;
  void loadList();
};

onMounted(async () => {
  await Promise.all([loadList(), loadUnread()]);
});

// ── Thread ──────────────────────────────────────────────────────────

// Аудит 28.12: гонка открытых тредов — клик A, потом B; ответ A мог прийти
// последним и перезаписать тред B (ответ уходил не тому адресату).
let threadSeq = 0;
const openThread = async (peerId: number) => {
  const seq = ++threadSeq;
  openPeer.value = peerId;
  threadLoading.value = true;
  threadError.value = null;
  replyBody.value = '';
  sendError.value = null;
  try {
    const res = await api.request<{ items: Message[] }>(`/messages/thread/${peerId}`);
    if (seq !== threadSeq) return; // открыли другой тред — устаревший ответ выбрасываем
    thread.value = res.items;
    await Promise.all([loadUnread(), refreshListQuiet()]);
  } catch (e: any) {
    if (seq !== threadSeq) return;
    threadError.value = e?.data?.message || t('me.threadLoadError');
  } finally {
    if (seq === threadSeq) threadLoading.value = false;
  }
};

/** Тихая перезагрузка списка (после прочтения/ответа — без spinner'а). */
const refreshListQuiet = async () => {
  try {
    const res = await api.request<{ items: Message[]; total: number }>(
      `/messages/${box.value}`,
      { params: { limit: PAGE } },
    );
    items.value = res.items;
    total.value = res.total;
  } catch {
    // тихо: список обновим при следующем входе
  }
};

const closeThread = () => {
  openPeer.value = null;
  thread.value = [];
  void loadList();
};

const sendReply = async () => {
  if (openPeer.value == null) return;
  const body = replyBody.value.trim();
  if (!body) {
    sendError.value = t('me.enterText');
    return;
  }
  sending.value = true;
  sendError.value = null;
  try {
    await api.request('/messages', {
      method: 'POST',
      body: { toUserId: openPeer.value, body },
    });
    replyBody.value = '';
    const res = await api.request<{ items: Message[] }>(`/messages/thread/${openPeer.value}`);
    thread.value = res.items;
    await Promise.all([loadUnread(), refreshListQuiet()]);
  } catch (e: any) {
    sendError.value = e?.data?.message || t('me.sendError');
  } finally {
    sending.value = false;
  }
};

const formatDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
};
</script>

<template>
  <div class="px-4 py-8 sm:px-6 lg:px-8">
    <MeNav active="messages" />

    <h1 class="mb-4 text-2xl font-semibold text-slate-950 dark:text-white">
      Сообщения
    </h1>

    <!-- Переключение ящиков -->
    <div class="mb-4 flex gap-2">
      <button
        class="rounded-xl px-4 py-2 text-sm font-medium transition"
        :class="box === 'incoming'
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'"
        @click="switchBox('incoming')"
      >
        Входящие
        <ClientOnly>
          <span
            v-if="unread"
            class="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-xs font-semibold text-white"
          >
            {{ unread }}
          </span>
        </ClientOnly>
      </button>
      <button
        class="rounded-xl px-4 py-2 text-sm font-medium transition"
        :class="box === 'outgoing'
          ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'"
        @click="switchBox('outgoing')"
      >
        Отправленные
        <span class="ml-1 opacity-70">{{ total }}</span>
      </button>
    </div>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>

    <!-- Thread-переписка -->
    <div
      v-if="openPeer != null"
      class="surface-card p-5"
    >
      <div class="mb-4 flex items-center justify-between gap-2">
        <button
          class="text-sm text-brand-700 hover:underline dark:text-brand-300"
          @click="closeThread"
        >
          ← К списку
        </button>
        <h2 class="truncate text-lg font-semibold text-slate-950 dark:text-white">
          Переписка: {{ peerName(openPeer) }}
        </h2>
      </div>

      <div
        v-if="threadLoading"
        class="flex justify-center py-6"
      >
        <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-brand-600" />
      </div>
      <div
        v-else-if="threadError"
        class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
      >
        {{ threadError }}
      </div>
      <template v-else>
        <ul class="mb-4 flex max-h-[28rem] flex-col gap-2 overflow-y-auto">
          <li
            v-for="m in thread"
            :key="m.id"
            class="flex"
            :class="user && m.fromUserId === user.id ? 'justify-end' : 'justify-start'"
          >
            <div
              class="max-w-[80%] rounded-2xl px-3 py-2 text-sm"
              :class="user && m.fromUserId === user.id
                ? 'bg-brand-600 text-white'
                : 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100'"
            >
              <p class="whitespace-pre-line">
                {{ m.body }}
              </p>
              <p
                class="mt-1 text-right text-[11px]"
                :class="user && m.fromUserId === user.id ? 'text-white/70' : 'text-slate-400'"
              >
                {{ formatDate(m.createdAt) }}
              </p>
            </div>
          </li>
        </ul>

        <div class="flex flex-col gap-2">
          <textarea
            v-model="replyBody"
            rows="3"
            maxlength="2000"
            class="input-base"
            :placeholder="$t('me.composePlaceholder')"
            @keydown.enter.exact.prevent="sendReply"
          />
          <div
            v-if="sendError"
            class="rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
          >
            {{ sendError }}
          </div>
          <div>
            <button
              class="btn-primary"
              :disabled="sending"
              @click="sendReply"
            >
              {{ sending ? $t('common.sending') : $t('common.send') }}
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- Список сообщений -->
    <div
      v-else-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <p
      v-else-if="!items.length"
      class="surface-muted px-4 py-10 text-center text-sm text-slate-700 dark:text-slate-300"
    >
      {{ box === 'incoming' ? $t('me.emptyIncoming') : $t('me.emptyOutgoing') }}
    </p>

    <ul
      v-else
      class="flex flex-col gap-2"
    >
      <li
        v-for="m in items"
        :key="m.id"
      >
        <button
          class="surface-card flex w-full items-start gap-3 p-4 text-left transition hover:border-brand-300"
          @click="openThread(box === 'incoming' ? m.fromUserId : m.toUserId)"
        >
          <span
            v-if="box === 'incoming' && !m.readAt"
            class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-red-500"
            :title="$t('me.unreadTitle')"
          />
          <span
            v-else
            class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-transparent"
          />
          <span class="min-w-0 flex-1">
            <span class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="truncate text-sm font-semibold text-slate-900 dark:text-white">
                {{ peerName(box === 'incoming' ? m.fromUserId : m.toUserId) }}
                <span class="font-normal text-slate-400">
                  ({{ box === 'incoming' ? $t('me.fromShort') : $t('me.toShort') }})
                </span>
              </span>
              <span class="shrink-0 text-xs text-slate-400">{{ formatDate(m.createdAt) }}</span>
            </span>
            <span class="mt-1 line-clamp-2 block text-sm text-slate-600 dark:text-slate-300">
              {{ m.body }}
            </span>
          </span>
        </button>
      </li>
    </ul>
  </div>
</template>