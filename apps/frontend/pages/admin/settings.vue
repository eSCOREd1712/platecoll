<script setup lang="ts">
import { useApi } from '~/composables/useApi';

/**
 * /admin/settings — настройки валюты (задача 12, API задачи 06):
 * GET/PUT /api/admin/settings/rates. Ручной курс USD/EUR (null = автокурс ЦБ)
 * и процент над курсом. Эффективные курсы показываются сразу (пересчёт
 * применяется без перезапуска — settings.service читает app_settings на запрос).
 */
definePageMeta({
  layout: 'admin',
  middleware: ['auth', 'admin'],
});

interface RateSettings {
  rateUsdManual: number | null;
  rateEurManual: number | null;
  rateMarginPercent: number;
}
interface EffectiveRates {
  usd: number | null;
  eur: number | null;
  updatedAt: string | null;
  marginPercent: number;
}
type RatesResponse = RateSettings & { effective: EffectiveRates };

const api = useApi();

const data = ref<RatesResponse | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const saveMsg = ref<string | null>(null);

const form = ref({
  rateUsdManual: '',
  rateEurManual: '',
  rateMarginPercent: '',
});
const saving = ref(false);

const load = async () => {
  loading.value = true;
  error.value = null;
  try {
    const res = await api.request<RatesResponse>('/admin/settings/rates');
    data.value = res;
    form.value = {
      rateUsdManual: res.rateUsdManual != null ? String(res.rateUsdManual) : '',
      rateEurManual: res.rateEurManual != null ? String(res.rateEurManual) : '',
      rateMarginPercent: String(res.rateMarginPercent),
    };
  } catch (e) {
    error.value = 'Не удалось загрузить настройки курсов';
    console.error(e);
  } finally {
    loading.value = false;
  }
};

onMounted(load);

const parseOrNull = (v: string): number | null | undefined => {
  const trimmed = v.trim();
  if (trimmed === '') return null; // пустая строка = сброс override
  const n = Number(trimmed.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined; // NaN-маркер ошибки (проверит submit)
};

const save = async () => {
  saveMsg.value = null;
  const usd = parseOrNull(form.value.rateUsdManual);
  const eur = parseOrNull(form.value.rateEurManual);
  const margin = Number(form.value.rateMarginPercent.replace(',', '.'));
  if (usd === undefined || eur === undefined || !Number.isFinite(margin)) {
    error.value = 'Курсы и процент — числа (пустое поле курса = сброс к автокурсу ЦБ)';
    return;
  }
  if (margin < 0 || margin > 1000) {
    error.value = 'Процент — число от 0 до 1000';
    return;
  }
  saving.value = true;
  error.value = null;
  try {
    const res = await api.request<RatesResponse>('/admin/settings/rates', {
      method: 'PUT',
      body: {
        rateUsdManual: usd,
        rateEurManual: eur,
        rateMarginPercent: margin,
      },
    });
    data.value = { ...res, effective: data.value?.effective ?? res.effective };
    saveMsg.value = 'Сохранено. Эффективные курсы пересчитаны (без перезапуска).';
    await load();
  } catch (e: any) {
    error.value = e?.data?.message || 'Не удалось сохранить настройки';
  } finally {
    saving.value = false;
  }
};

const fmt = (v: number | null): string =>
  v == null ? '—' : String(v).replace('.', ',');
</script>

<template>
  <div>
    <h1 class="mb-1 text-2xl font-semibold text-slate-950 dark:text-white">
      Настройки валюты
    </h1>
    <p class="mb-6 text-sm text-slate-700 dark:text-slate-300">
      Ручной курс приоритетнее курса ЦБ; процент применяется всегда. Пустое поле курса — сброс к автокурсу ЦБ.
      Применяется без перезапуска сервера.
    </p>

    <div
      v-if="error"
      class="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-200"
    >
      {{ error }}
    </div>
    <div
      v-if="saveMsg"
      class="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
    >
      {{ saveMsg }}
    </div>

    <div
      v-if="loading"
      class="flex justify-center py-10"
    >
      <div class="h-10 w-10 animate-spin rounded-full border-b-2 border-brand-600" />
    </div>

    <div
      v-else-if="data"
      class="grid gap-4 lg:grid-cols-2"
    >
      <!-- Форма -->
      <div class="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 class="mb-4 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          Правка
        </h2>
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Курс USD, ₽ (ручной)</label>
            <input
              v-model="form.rateUsdManual"
              type="text"
              inputmode="decimal"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              placeholder="пусто = ЦБ"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Курс EUR, ₽ (ручной)</label>
            <input
              v-model="form.rateEurManual"
              type="text"
              inputmode="decimal"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              placeholder="пусто = ЦБ"
            >
          </div>
          <div>
            <label class="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">Процент к курсу, %</label>
            <input
              v-model="form.rateMarginPercent"
              type="text"
              inputmode="decimal"
              class="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
          </div>
        </div>
        <div class="mt-4">
          <button
            class="inline-flex items-center justify-center rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50"
            :disabled="saving"
            @click="save"
          >
            {{ saving ? 'Сохранение…' : 'Сохранить' }}
          </button>
        </div>
      </div>

      <!-- Текущие значения -->
      <div class="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 class="mb-4 text-sm font-semibold text-slate-500 uppercase dark:text-slate-400">
          Сейчас
        </h2>
        <dl class="grid grid-cols-2 gap-3 text-sm">
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              USD эффективный
            </dt>
            <dd class="mt-1 text-lg font-semibold text-slate-900 dark:text-white">
              {{ fmt(data.effective.usd) }} ₽
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              EUR эффективный
            </dt>
            <dd class="mt-1 text-lg font-semibold text-slate-900 dark:text-white">
              {{ fmt(data.effective.eur) }} ₽
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              USD ручной
            </dt>
            <dd class="mt-1 font-medium text-slate-900 dark:text-white">
              {{ fmt(data.rateUsdManual) }}
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              EUR ручной
            </dt>
            <dd class="mt-1 font-medium text-slate-900 dark:text-white">
              {{ fmt(data.rateEurManual) }}
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              Процент (дефолт 10)
            </dt>
            <dd class="mt-1 font-medium text-slate-900 dark:text-white">
              {{ fmt(data.rateMarginPercent) }}%
            </dd>
          </div>
          <div class="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60">
            <dt class="text-xs text-slate-700 dark:text-slate-300">
              Курс ЦБ обновлён
            </dt>
            <dd class="mt-1 font-medium text-slate-900 dark:text-white">
              {{ data.effective.updatedAt ? new Date(data.effective.updatedAt).toLocaleString('ru-RU') : '—' }}
            </dd>
          </div>
        </dl>
        <p class="mt-3 text-xs text-slate-400 dark:text-slate-500">
          Публичный источник для фронта: GET /api/rates/current (то же значение).
        </p>
      </div>
    </div>
  </div>
</template>