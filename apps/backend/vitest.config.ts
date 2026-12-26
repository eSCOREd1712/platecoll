import { defineConfig } from 'vitest/config';
import swc from 'unplugin-swc';

/**
 * Vitest для backend unit-тестов (test/units/**).
 *
 * Алиасы не нужны: в apps/backend/tsconfig.json нет "paths"/baseUrl-алиасов
 * (импорты относительные), поэтому resolve.alias пустой.
 *
 * Транспайляция — SWC (не esbuild): esbuild не эмитит emitDecoratorMetadata,
 * а декораторы TypeORM без design:type-метаданных падают с ColumnTypeUndefinedError.
 * Настройки эквивалентны apps/backend/tsconfig.json (experimentalDecorators +
 * emitDecoratorMetadata).
 *
 * Тесты — чистый unit: без сети и без БД (см. test/units/*.spec.ts).
 */
export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['test/**/*.spec.ts'],
    setupFiles: ['./test/setup.ts'],
  },
});