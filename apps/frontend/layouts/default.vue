<script setup lang="ts">
import { useAuth } from '~/composables/useAuth';
import { useBranding } from '~/composables/useBranding';
import ThemeToggle from '~/components/ThemeToggle.vue';
import LanguageSwitch from '~/components/LanguageSwitch.vue';

/**
 * layouts/default.vue — дефолтный layout для публичных/гостевых страниц.
 * Глобальный хедер с брендом, навигацией, LanguageSwitch/ThemeToggle;
 * «Админ»+выход — если авторизован, Вход/Регистрация — если гость
 * (задача 11: публичные страницы должны иметь навигацию без логина).
 * /admin/** использует layouts/admin.vue (свой сайдбар) — этот хедер там не нужен.
 *
 * SWR-фикс (задача 11, дуальная проверка): auth-зависимая часть хедера — под
 * <ClientOnly>, т.к. /catalog/** и /plates/** кэшируются (swr 60с): SSR-HTML
 * не должен зависеть от cookie auth_logged_in, иначе кэш отдаст чужой вариант
 * шапки. LanguageSwitch/ThemeToggle остаются в SSR (не cookie-зависимы).
 *
 * Мобильный адаптив (задача 15): на <640px ссылка «Каталог» НЕ скрыта — она
 * переносится второй строкой (flex-wrap + order), текст бренда скрывается
 * (остаётся логотип), кнопки компактные (h-9/py-уменьшенные пады).
 */
const { isAuthenticated, logout } = useAuth();
const { title, subtitle } = useBranding();
// Двухцветный бренд (Manrope): «Plate» bold + «coll» violet. Если branding-титул
// начинается с «Plate» — делим на две части, иначе рендерим титул целиком как раньше.
const brandParts = computed(() => {
  const m = title.value.match(/^(Plate)(.+)$/);
  return m ? [m[1], m[2]] : null;
});
// Локале-путь для внутренних переходов (ru — без префикса, en — /en/**).
const localePath = useLocalePath();
</script>

<template>
  <div class="min-h-screen bg-slate-50 transition-colors duration-200 dark:bg-slate-950">
    <header
      class="sticky top-0 z-40 border-b border-slate-200/80 bg-white/80 backdrop-blur-xl transition-colors duration-200 dark:border-slate-800 dark:bg-slate-950/80"
    >
      <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-3 sm:gap-x-4 sm:px-6 sm:py-4 lg:px-8">
        <button
          class="order-1 flex min-w-0 items-center gap-2 text-left sm:gap-3"
          @click="navigateTo(localePath('/'))"
        >
          <span
            class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white shadow-soft ring-1 ring-slate-200/70 sm:h-11 sm:w-11 dark:ring-slate-700"
          >
            <!-- Монограмма v5 (artifacts/logos/v5-monogram.svg, квадратный кроп без вордмарка). -->
            <img
              src="/logo-icon.svg"
              alt=""
              class="h-7 w-7 sm:h-8 sm:w-8"
              aria-hidden="true"
            >
          </span>
          <!-- Текст бренда скрыт на мобильной (<640px): остаётся логотип, хедер компактный. -->
          <span class="hidden min-w-0 sm:block">
            <span class="brand-mark block truncate text-3xl leading-none text-slate-950 dark:text-white sm:text-4xl">
              <template v-if="brandParts">
                <span class="font-bold">{{ brandParts[0] }}</span><span class="font-normal text-violet-600 dark:text-violet-400">{{ brandParts[1] }}</span>
              </template>
              <template v-else>{{ title }}</template>
            </span>
            <!-- Подзаголовок опционален (env BRAND_SUBTITLE): пустой по умолчанию,
                 не рендерится вовсе — никакого хардкода от сетапа. -->
            <span
              v-if="subtitle"
              class="block text-sm text-slate-500 dark:text-slate-400"
            >{{ subtitle }}</span>
          </span>
        </button>

        <!-- Навигация видна на всех ширинах (задача 15): на <640px — вторая строка. -->
        <nav class="order-3 flex w-full items-center gap-1 sm:order-2 sm:w-auto">
          <NuxtLinkLocale
            to="/catalog"
            class="rounded-xl px-2.5 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white sm:px-3"
          >
            {{ $t('nav.catalog') }}
          </NuxtLinkLocale>
        </nav>

        <div class="order-2 flex items-center gap-1.5 sm:order-3 sm:gap-2">
          <!-- LanguageSwitch — от маршрута/URL, ThemeToggle — client preference
               (локаальная тема): cookie-независимы → остаются в SSR-HTML. -->
          <LanguageSwitch />
          <ThemeToggle />
          <!-- Auth-зависимый блок — ClientOnly (SWR-фикс): SSR-HTML одинаков для
               всех гостей, реальный вариант (Админ/Выйти vs Войти/Регистрация)
               подставит гидратация по cookie auth_logged_in. -->
          <ClientOnly>
            <template v-if="isAuthenticated">
              <!-- Личный кабинет (задача 12): /me/* под middleware auth. -->
              <NuxtLink
                to="/me/collection"
                class="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.501 20.118a7.5 7.5 0 0 1 14.998 0A17.933 17.933 0 0 1 12 21.75c-2.676 0-5.216-.584-7.499-1.632Z"
                /></svg>
                {{ $t('nav.me') }}
              </NuxtLink>
              <NuxtLink
                to="/admin"
                class="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M12 11c0 1.657-1.343 3-3 3S6 12.657 6 11V8a6 6 0 1 1 12 0v3c0 3.314-2.686 6-6 6h-1"
                /><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M9 14v2a3 3 0 1 0 6 0v-2"
                /></svg>
                {{ $t('nav.admin') }}
              </NuxtLink>
              <button
                class="inline-flex h-9 items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                @click="logout"
              >
                {{ $t('nav.logout') }}
              </button>
            </template>
            <template v-else>
              <NuxtLinkLocale
                to="/login"
                class="inline-flex h-9 items-center rounded-xl border border-slate-200 bg-white px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {{ $t('nav.login') }}
              </NuxtLinkLocale>
              <NuxtLinkLocale
                to="/register"
                class="inline-flex h-9 items-center rounded-xl bg-brand-600 px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-white transition hover:bg-brand-700"
              >
                {{ $t('nav.register') }}
              </NuxtLinkLocale>
            </template>
          </ClientOnly>
        </div>
      </div>
    </header>

    <main class="mx-auto flex min-h-[calc(100vh-88px)] max-w-7xl flex-col">
      <slot />
    </main>
  </div>
</template>