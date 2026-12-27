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
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-soft sm:h-11 sm:w-11">
            <svg
              class="h-5 w-5 sm:h-6 sm:w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z"
              />
            </svg>
          </span>
          <!-- Текст бренда скрыт на мобильной (<640px): остаётся логотип, хедер компактный. -->
          <span class="hidden min-w-0 sm:block">
            <span class="block truncate text-lg font-semibold text-slate-950 dark:text-white">{{ title }}</span>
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