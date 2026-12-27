import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/**
 * Базовый набор правил монорепозитория (общий для корня, apps/backend и apps/frontend).
 * Конфиги воркспейсов импортируют `shared` и надстраивают свои парсеры/плагины.
 */
export const shared = [
  eslint.configs.recommended,
  {
    rules: {
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
];

/**
 * Корневой flat-config: линтуется только корень репозитория
 * (playwright.config.mts, scripts/*.mjs). Apps и e2e линтуются собственными
 * конфигами через `npm run lint --workspaces` (см. package.json).
 */
export default tseslint.config(
  {
    ignores: [
      'apps/**',
      'e2e/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/.nuxt/**',
      '**/.output/**',
      'docs/**',
      // Генерируемый вывод тестов (в .gitignore): trace-ассеты HTML-репорта
      // не должны ломать корневой линт (задача 12).
      'playwright-report/**',
      'test-results/**',
    ],
  },
  ...shared,
  ...tseslint.configs.recommended,
  {
    // Существующие скрипты (задача 17): existing-нарушения репортятся
    // warning'ами, чистка — отдельная задача.
    rules: {
      '@typescript-eslint/no-unused-vars': 'warn',
      'no-empty': 'warn',
    },
  },
  {
    languageOptions: {
      globals: globals.node,
    },
  },
);