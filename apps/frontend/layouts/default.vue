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
const { isAuthenticated, isAdmin, logout, user, fetchUser } = useAuth();
const { title, subtitle } = useBranding();

// Гейтинг «Админ»-ссылки по роли: user грузится лениво (middleware — только
// /admin/** и /me/**), поэтому при входе на страницу с живой cookie-сессией
// дозапрашиваем /auth/me (роль из БД). Иначе после перезагрузки role неизвестна
// и ссылка скрылась бы даже у админа.
onMounted(() => {
  if (isAuthenticated.value && !user.value) {
    void fetchUser();
  }
});
const route = useRoute();
// Двухцветный бренд (Manrope): «Plate» bold + «coll» violet. Если branding-титул
// начинается с «Plate» — делим на две части, иначе рендерим титул целиком как раньше.
const brandParts = computed(() => {
  const m = title.value.match(/^(Plate)(.+)$/);
  return m ? [m[1], m[2]] : null;
});
// Локале-путь для внутренних переходов (ru — без префикса, en — /en/**).
const localePath = useLocalePath();
// Сайдбары каталога (дерево иерархии + поиск) — на главной (/), в /catalog/**,
// на страницах типов /plates/** и в кабинете /me/** (решение пользователя 28.12:
// «опять нет сайдбаров» на главной). Срезаем ТОЛЬКО реальный префикс локали:
// старый regex /^^\/[a-z]{2}(?=\/)/ принимал '/me' за локаль и прятал
// сайдбары в ЛК (RU).
const isCatalogRoute = computed(() => {
  const stripped = route.path.replace(/^\/en(?=\/|$)/, '');
  const p = stripped === '' ? '/' : stripped;
  return p === '/' || p === '/catalog' || p.startsWith('/catalog/') || p.startsWith('/plates/') || p.startsWith('/me/');
});
</script>

<template>
  <!-- Фон — «фирменный холст» из body (style.css), чтобы карточки читались на фоне. -->
  <div class="min-h-screen transition-colors duration-200">
    <header
      class="sticky top-0 z-40 border-b border-slate-200/80 bg-white/80 backdrop-blur-xl transition-colors duration-200 dark:border-slate-800 dark:bg-slate-950/80"
    >
      <div class="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-2 gap-y-2 px-3 py-3 sm:gap-x-4 sm:px-6 sm:py-4 lg:px-8">
        <button
          class="order-1 flex min-w-0 items-center gap-2 text-left sm:gap-3"
          @click="navigateTo(localePath('/'))"
        >
          <span
            class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white shadow-soft ring-1 ring-slate-300/80 sm:h-11 sm:w-11 dark:ring-slate-700"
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
                <span class="font-extrabold">{{ brandParts[0] }}</span><span class="font-medium text-violet-600 dark:text-violet-400">{{ brandParts[1] }}</span>
              </template>
              <template v-else>{{ title }}</template>
            </span>
            <!-- Подзаголовок опционален (env BRAND_SUBTITLE): пустой по умолчанию,
                 не рендерится вовсе — никакого хардкода от сетапа. -->
            <span
              v-if="subtitle"
              class="block text-sm text-slate-700 dark:text-slate-300"
            >{{ subtitle }}</span>
          </span>
        </button>

        <!-- Навигация убрана из шапки (решение пользователя 2026-12-27):
             клик по бренду ведёт на главную (поиск+континенты). -->
        <nav
          class="hidden"
          aria-hidden="true"
        />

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
              <!-- Переписки (28.12): иконка письма с бейджем непрочитанных → /me/messages. -->
              <HeaderMessagesLink />
              <!-- Личный кабинет (задача 12): /me/* под middleware auth. -->
              <NuxtLink
                to="/me/collection"
                class="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs sm:h-9 sm:px-2.5 font-medium text-slate-900 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <svg
                  class="h-3.5 w-3.5"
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
                <span
                  v-if="user?.login"
                  class="ml-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-normal text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                >{{ user.login }}</span>
              </NuxtLink>
              <!-- Гейтинг по роли: «Админ» виден только admin (isAdmin из /auth/me,
                   роль из БД). Юзер видит только «Кабинет» и «Выйти». -->
              <NuxtLink
                v-if="isAdmin"
                to="/admin"
                class="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs sm:h-9 sm:px-2.5 font-medium text-slate-900 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <svg
                  class="h-3.5 w-3.5"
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
                class="inline-flex h-8 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 text-xs sm:h-9 sm:px-2.5 font-medium text-slate-900 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                @click="logout"
              >
                {{ $t('nav.logout') }}
              </button>
            </template>
            <template v-else>
              <NuxtLinkLocale
                to="/login"
                class="inline-flex h-9 items-center rounded-xl border border-slate-200 bg-white px-2.5 text-sm sm:h-11 sm:px-3 font-medium text-slate-900 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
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

    <main
      class="mx-auto flex min-h-[calc(100vh-88px)] flex-col"
      :class="isCatalogRoute ? 'max-w-[1700px]' : 'max-w-7xl'"
    >
      <!-- Каталог: сайдбары — иерархия слева, окна поиска справа.
           На узких экранах сайдбары скрыты (мобильный UX прежний). -->
      <div
        v-if="isCatalogRoute"
        class="mx-auto flex w-full max-w-[1700px] flex-1 items-start gap-6 lg:px-6"
      >
        <aside
          class="sticky top-24 hidden max-h-[calc(100dvh-7rem)] w-64 shrink-0 overflow-y-auto rounded-2xl border border-slate-200/80 bg-white/80 p-3 backdrop-blur-sm lg:block dark:border-slate-800 dark:bg-slate-900/80"
        >
          <!-- ClientOnly: цепочка данных дерева (страна → континент → страны)разрешается
               по-разному на SSR и клиенте, что давало hydration-mismatch; дерево —
               вспомогательная навигация, контент страниц остаётся в SSR. -->
          <ClientOnly>
            <CatalogTree />
            <template #fallback>
              <div class="space-y-2">
                <div class="h-4 w-2/3 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div class="h-4 w-1/2 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
                <div class="h-4 w-3/5 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
              </div>
            </template>
          </ClientOnly>
        </aside>
        <div class="min-w-0 flex-1">
          <slot />
        </div>
        <aside
          class="sticky top-24 hidden max-h-[calc(100dvh-7rem)] w-72 shrink-0 overflow-y-auto xl:block"
        >
          <CatalogSearch />
        </aside>
      </div>
      <slot v-else />
    </main>
  </div>
</template>