import { describe, expect, it, vi, afterEach } from 'vitest';
import { assertAdminPasswordPolicy } from '../../src/env';

/**
 * Unit-тесты prod-политики seed-админа (ponytail-audit 2026-12-28, п.5):
 * пустая БД в production без ADMIN_PASSWORD → отказ запуска вместо живого
 * admin/admin. Тот же паттерн, что у JWT_SECRET (M2, task19-security.spec.ts);
 * проверка места вызова — AppModule.seedAdmin() при count.total === 0.
 */
describe('assertAdminPasswordPolicy — дефолтного пароля админа в проде нет (аудит, п.5)', () => {
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
  };

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.restoreAllMocks();
  });

  it('production без ADMIN_PASSWORD → process.exit(1) + понятный лог', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NODE_ENV = 'production';
    delete process.env.ADMIN_PASSWORD;

    expect(() => assertAdminPasswordPolicy()).not.toThrow();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(String(errSpy.mock.calls[0]?.[0] ?? '')).toContain('ADMIN_PASSWORD');
  });

  it('production с ADMIN_PASSWORD → запускается штатно', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_PASSWORD = 'strong-pass';

    expect(() => assertAdminPasswordPolicy()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('не-production без ADMIN_PASSWORD → не падает (девосистема прежняя: дефолт)', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    process.env.NODE_ENV = 'development';
    delete process.env.ADMIN_PASSWORD;

    expect(() => assertAdminPasswordPolicy()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
  });
});