// https://nuxt.com/docs/api/configuration/nuxt-config
//
// Nuxt 3 (SSR) — edge-сервис на порту 3000 (по умолчанию).
// Backend (Nest) — внутренний API на 3001 (по умолчанию); Nuxt проксирует /api/** туда.
//
// Порты задаются через env-файлы в папках сервисов (и через внешнее окружение):
//   apps/frontend/.env.local →  PORT (порт самого frontend, dev-сервера)
//   apps/backend/.env.local  →  PORT (порт backend)
// Ссылки между сервисами — через NUXT_API_BASE (серверный base у frontend)
// и CORS_ORIGIN (разрешённый origin у backend).
//
// runtimeConfig:
//   - public.apiBase = '/api'         — клиентский fetch (через Nitro-прокси);
//   - apiBase (server-only)           — серверный fetch при SSR (прямой http://backend:3001/api).
//
// Переменные окружения (переопределяют дефолты):
//   PORT                  — порт dev-сервера (по умолчанию 3000, только для nuxt dev);
//   NUXT_PUBLIC_API_BASE  — клиентский base (по умолчанию '/api');
//   NUXT_API_BASE         — серверный base (по умолчанию 'http://backend:3001/api',
//                           в dev — 'http://localhost:3001/api').
//
// В проде порт задают NITRO_PORT/NITRO_HOST (Nitro слушает их в рантайме;
// devServer ниже — только для nuxt dev).
//
// Чтобы вынести frontend на отдельный сервер — достаточно указать
// NUXT_API_BASE на публичный URL backend (без правок кода).

import * as dotenv from 'dotenv';

// Локальные переопределения из .env.local (gitignored, рядом с этим конфигом).
// Nuxt CLI (c12) подгружает только `.env`, поэтому .env.local подтягиваем сами —
// по той же схеме, что и backend (см. apps/backend/src/env.ts).
// override: true — значения из .env.local сильнее одноимённых из .env и внешнего
// окружения (та же семантика, что у backend/src/env.ts).
// Для портов и NUXT_* это основной способ локальной настройки без правки кода.
dotenv.config({ path: '.env.local', override: true });

const isProd = process.env.NODE_ENV === 'production';
const SERVER_API_BASE =
  process.env.NUXT_API_BASE ||
  (isProd ? 'http://backend:3001/api' : 'http://localhost:3001/api');

// Порт dev-сервера: PORT из .env / .env.local, fallback 3000.
// Пустое/некорректное значение → 3000. (Кроме чтения здесь, nuxi сам читает
// NUXT_PORT/NITRO_PORT/PORT из реального окружения с более высоким приоритетом.)
const DEV_PORT = Number(process.env.PORT) || 3000;

export default defineNuxtConfig({
  compatibilityDate: '2024-11-01',
  dev: true,
  // Nuxt DevTools выключены (решение пользователя 2026-12-27): плавающий бейдж мешает приёмке UI.
  devtools: { enabled: false },

  ssr: true,

  // Задача 10: локализация RU/EN (@nuxtjs/i18n).
  // ru — дефолт БЕЗ префикса; en — С префиксом /en (strategy prefix_except_default).
  // SSR определяет язык запроса по маршруту (/en/** → en); cookie-редирект по
  // Accept-Language отключён осознанно (детектор ломает deeplink-и и ботов) —
  // переключение явное через URL; словари лежат в i18n/locales/*.json.
  modules: ['@nuxtjs/i18n'],
  i18n: {
    locales: [
      { code: 'ru', language: 'ru-RU', file: 'ru.json', name: 'Русский' },
      { code: 'en', language: 'en-US', file: 'en.json', name: 'English' },
    ],
    defaultLocale: 'ru',
    strategy: 'prefix_except_default',
    langDir: 'locales/',
    // Путь к файлу опций vue-i18n (fallbackLocale: ru). В @nuxtjs/i18n v10 путь
    // резолвится ОТ restructureDir (i18n/) — не 'i18n/i18n.config' (тогда модуль
    // искал i18n/i18n/i18n.config и ронял «not found» в лог; фикс дуальной проверки 12).
    vueI18n: 'i18n.config',
    detectBrowserLanguage: false,
  },

  // Публичная часть (/, /login) — полноценный SSR.
  // /admin — целевой ориентир тоже SSR (меню/хром админки приходят готовыми).
  // Если cookie-auth окажется рискованным — можно переключить admin на CSR-shell
  // через routeRules: { '/admin/**': { ssr: false } }. Сейчас оставляем SSR.
  routeRules: {
    // Прокси /api/** → backend (Nitro проксирует на сервере; клиент идёт через свой же origin).
    '/api/**': { proxy: `${SERVER_API_BASE.replace(/\/$/, '')}/**` },
    // Задача 11: SWR-кэш публичных SSR-страниц (60с) — каталог и витрины не
    // зависят от авторизации, контент меняется редко (админ/импорт).
    '/catalog/**': { swr: 60 },
    '/plates/**': { swr: 60 },
    // Персональные страницы — БЕЗ кэша (AC задачи 11): no-store запрещает
    // кэш и Nitro, и браузеру/CDN;/swr сюда намеренно не добавляем.
    '/users/**': { headers: { 'Cache-Control': 'no-store' } },
    '/me/**': { headers: { 'Cache-Control': 'no-store' } },
    // EN-версии персональных страниц (/en/me/**) — тот же no-store: при
    // strategy prefix_except_default англоязычный путь НЕ покрывается '/me/**'.
    '/en/me/**': { headers: { 'Cache-Control': 'no-store' } },
    // Ponytail-audit 28.12 (frontend №3): то же для EN-профилей — /users/**
    // не матчится на /en/users/**.
    '/en/users/**': { headers: { 'Cache-Control': 'no-store' } },
    // Ponytail-audit 2026-12-28 (п.6): security-заголовки на всех SSR-страницах
    // (clickjacking /admin/**, MIME-sniffing, referrer-leak). Nitro мержит
    // совпадающие правила через defu (deep merge), поэтому '/**' не затирает
    // Cache-Control no-store у /users/** и др. (разные имена заголовков).
    // CSP — поэтапно: inline-стили Nuxt ломают строгий CSP без nonce.
    '/**': {
      headers: {
        'X-Frame-Options': 'DENY',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
      },
    },
  },

  runtimeConfig: {
    // server-only (НЕ утекает в клиентский бандл)
    apiBase: SERVER_API_BASE,
    public: {
      apiBase: process.env.NUXT_PUBLIC_API_BASE || '/api',
    },
  },

  app: {
    head: {
      htmlAttrs: { lang: 'ru' },
      meta: [
        { charset: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ],
      link: [{ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
      // Анти-FOUC тёмной темы: синхронный скрипт в <head> выполняется ДО первой
      // отрисовки, читает cookie theme_preference и навешивает .dark + инлайн-фон
      // на <html>. Страхует случаи, когда SSR/SWR-кэш отдал HTML без класса:
      // /catalog/** и /plates/** кэшируются (swr: 60) без вариации по cookie.
      // Логика зеркалит composables/useTheme.ts (theme.server.ts / initThemeClient).
      script: [
        {
          innerHTML: `(function(){try{var c=document.cookie.match(/(?:^|;\\s*)theme_preference=(light|dark|system)/);var p=c?c[1]:'system';var h=document.documentElement;var d=p==='dark'||(p==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);if(d){h.classList.add('dark');h.style.colorScheme='dark';h.style.backgroundColor='#0b1020';}else{h.classList.remove('dark');h.style.colorScheme='light';}}catch(e){}})();`,
          tagPosition: 'head',
        },
      ],
    },
  },

  css: ['~/assets/css/style.css'],

  postcss: {
    plugins: {
      tailwindcss: {},
      autoprefixer: {},
    },
  },

  typescript: {
    strict: true,
    typeCheck: false, // typecheck запускаем отдельно (nuxi typecheck / vue-tsc)
  },

  // Порт dev-сервера — из PORT (см. DEV_PORT выше); backend по умолчанию на 3001.
  devServer: {
    port: DEV_PORT,
  },

  // Nitro: в проде порт задаётся через NITRO_PORT env (см. Dockerfile.frontend),
  // хост — NITRO_HOST=0.0.0.0. Здесь только dev-настройки.

  // Nuxt 3 авто-импортит composables/, components/, middleware/, plugins/ —
  // явно указывать dirs не нужно. Псевдоним '~' и '@' → корень apps/frontend.
});