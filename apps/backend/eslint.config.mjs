import { shared } from '../../eslint.config.mjs';
import tseslint from 'typescript-eslint';
import n from 'eslint-plugin-n';
import globals from 'globals';

/**
 * ESLint flat-config backend (NestJS + TypeORM).
 * Наследует общие правила из корневого eslint.config.mjs (`shared`).
 *
 * Используется recommended (без type-checked) пресета: type-aware правила
 * требуют project service и заметно замедляют линт; детерминированные
 * ошибки типов и так ловит `npm run typecheck` (tsc --noEmit).
 */
export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'data/**', '**/*.sqlite'],
  },
  {
    // Явно для всего конфига (в т.ч. .mjs-конфиги): иначе typescript-eslint
    // видит несколько кандидатов (корень монорепозитория + apps/backend).
    languageOptions: {
      parserOptions: { tsconfigRootDir: import.meta.dirname },
    },
  },
  ...shared,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        // Явно: иначе typescript-eslint видит несколько кандидатов
        // (корень монорепозитория + apps/backend) и падает с Parsing error.
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { n },
    rules: {
      // Минимальный набор eslint-plugin-n для CommonJS/Nest-кода.
      'n/handle-callback-err': 'warn',
      'n/no-callback-literal': 'error',
      'n/callback-return': 'error',
      // Существующий код (задача 17 запрещает править src/): Existing-нарушения
      // репортятся warning'ами, чистка — отдельная задача. Не inline-disable,
      // проблемы остаются видимыми в отчёте линтера.
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-require-imports': 'warn',
      'no-control-regex': 'warn',
      'prefer-const': 'warn',
    },
  },
);