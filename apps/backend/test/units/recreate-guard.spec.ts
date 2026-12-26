import { describe, expect, it } from 'vitest';
import { isDefaultDevSqlite } from '../../src/database/recreate-db';

/**
 * Smoke-тест guard'а db:recreate (src/database/recreate-db.ts).
 * Функция чистая: без env, без БД, без process.exit — только булева логика.
 */
describe('isDefaultDevSqlite', () => {
  it('дефолтные dev-значения (sqlite + ./data/database.sqlite) → true', () => {
    expect(isDefaultDevSqlite('sqlite', './data/database.sqlite')).toBe(true);
  });

  it('произвольный путь к sqlite → false', () => {
    expect(isDefaultDevSqlite('sqlite', './data/recreate-target.sqlite')).toBe(false);
    expect(isDefaultDevSqlite('sqlite', '/var/lib/platecoll/platecoll.sqlite')).toBe(false);
  });

  it('postgres (любой путь) → false', () => {
    expect(isDefaultDevSqlite('postgres', './data/database.sqlite')).toBe(false);
    expect(isDefaultDevSqlite('postgres', '/var/lib/platecoll/db')).toBe(false);
  });
});