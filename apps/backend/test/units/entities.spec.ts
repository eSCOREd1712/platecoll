import { describe, expect, it } from 'vitest';
import { ENTITIES } from '../../src/database/entities';

/**
 * Smoke-тест единого списка сущностей (src/database/entities.ts).
 * Проверяет контракт «все доменные сущности зарегистрированы» без БД:
 * импорт модуля выполняет только декораторы TypeORM, соединения нет.
 */
describe('ENTITIES (src/database/entities.ts)', () => {
  it('содержит не менее 17 доменных сущностей', () => {
    expect(ENTITIES.length).toBeGreaterThanOrEqual(17);
  });

  it('каждая сущность — класс с непустым именем, имена уникальны', () => {
    const names: string[] = [];
    for (const entity of ENTITIES) {
      expect(typeof entity).toBe('function');
      expect(typeof entity.name).toBe('string');
      expect(entity.name.length).toBeGreaterThan(0);
      names.push(entity.name);
    }
    expect(new Set(names).size).toBe(names.length);
  });
});