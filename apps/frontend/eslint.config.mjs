import { shared } from '../../eslint.config.mjs';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';
import globals from 'globals';

/**
 * ESLint flat-config frontend (Nuxt 3 + Vue 3 SFC).
 * Наследует общие правила из корневого eslint.config.mjs (`shared`).
 */
export default tseslint.config(
  {
    ignores: ['.nuxt/**', '.output/**', 'node_modules/**', 'dist/**'],
  },
  ...shared,
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        // Явно: иначе typescript-eslint видит несколько кандидатов
        // (корень монорепозитория + apps/frontend) и падает с Parsing error.
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Nuxt auto-imports (ref, computed, useAsyncData, $fetch,
      // defineNuxtRouteMiddleware, useRuntimeConfig...) не объявлены как ESLint-глобалы;
      // идентификаторы и типы проверяет TS (vue-tsc), поэтому no-undef здесь неинформативен.
      'no-undef': 'off',
      // Nuxt file-based routing: страницы односложные (index.vue, login.vue) —
      // правило multi-word для них неприменимо.
      'vue/multi-word-component-names': 'off',
      // Существующий код (задача 17 запрещает править src/): Existing-нарушения
      // репортятся warning'ами, чистка — отдельная задача.
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        // <script lang="ts"> внутри SFC разбирает typescript-eslint parser.
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
        ecmaVersion: 'latest',
        sourceType: 'module',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
);