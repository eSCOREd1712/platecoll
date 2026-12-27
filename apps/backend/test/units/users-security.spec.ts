import { describe, expect, it, vi, beforeAll } from 'vitest';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UsersService } from '../../src/users/users.service';
import { UsersController } from '../../src/users/users.controller';
import { CreateUserDto } from '../../src/users/dto/create-user.dto';
import { UpdateUserDto } from '../../src/users/dto/update-user.dto';
import { AdminGuard } from '../../src/auth/admin.guard';
import { JwtAuthGuard } from '../../src/auth/jwt-auth.guard';

/**
 * Unit-тесты фиксов task07 (приватность + привилегии users-CRUD):
 * - findPublicProfile не раскрывает email через login (login===email → поля нет);
 * - update: admin — полный доступ; владелец — только profile-поля
 *   (role/password/login игнорируются); чужой юзер без admin → 403;
 * - POST/DELETE /users закрыты AdminGuard'ом (wiring + поведение guard'а);
 * - CreateUserDto требует email; create() пишет email и отклоняет дубликат.
 * Моки репозиториев, без БД и сети (как auth-activate.spec.ts).
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

let passwordHash: string;

beforeAll(async () => {
  passwordHash = await bcrypt.hash('owner-pass1', 4); // низкая стоимость — скорость тестов
});

function fakeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 5,
    login: 'u@test.local',
    passwordHash,
    role: 'user',
    email: 'u@test.local',
    emailVerified: false,
    avatarFileId: null,
    about: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeSvc(user: unknown | null, extra: Record<string, unknown> = {}) {
  const repo: AnyRepo = {
    findOne: vi.fn(async () => (user ? { ...(user as object) } : null)),
    save: vi.fn(async (x: unknown) => ({ ...(x as object) })),
    create: vi.fn((x: unknown) => ({ ...(x as object) })),
    delete: vi.fn(async () => ({ affected: 1 })),
    count: vi.fn(async () => 1),
    ...extra,
  };
  return { svc: new UsersService(repo), repo };
}

// ── Приватность публичного профиля ─────────────────────────────────────

describe('findPublicProfile — приватность (фикс task07)', () => {
  it('login===email → поле login не отдаётся (email не утекает)', async () => {
    const { svc } = makeSvc(fakeUser({ id: 3, login: 'a@test.local', email: 'a@test.local' }));
    const profile = await svc.findPublicProfile(3);
    expect(profile).not.toBeNull();
    expect(profile!.id).toBe(3);
    expect('login' in profile!).toBe(false);
    expect(Object.keys(profile!)).not.toContain('email');
  });

  it('login !== email → login отдаётся как есть', async () => {
    const { svc } = makeSvc(fakeUser({ id: 1, login: 'admin', email: null }));
    const profile = await svc.findPublicProfile(1);
    expect(profile!.login).toBe('admin');
  });

  it('несуществующий id → null', async () => {
    const { svc } = makeSvc(null);
    expect(await svc.findPublicProfile(99)).toBeNull();
  });
});

// ── Права на PATCH /users/:id ──────────────────────────────────────────

describe('UsersService.update — права (фикс task07)', () => {
  it('владелец не может поднять себе role/сменить пароль и login — они игнорируются, profile-поля применяются', async () => {
    const owner = fakeUser({ id: 5, role: 'user' });
    const { svc, repo } = makeSvc(owner);

    const res = await svc.update(
      5,
      { role: 'admin', password: 'hacked-pass1', login: 'impersonated', about: 'о себе' },
      { id: 5, role: 'user' },
    );

    expect(res!.role).toBe('user'); // эскалация отбита
    expect(res!.login).toBe('u@test.local');
    expect(res!.about).toBe('о себе'); // профильное поле владельца доступно
    // Пароль не пересчитан: в сохранённой сущности хэш прежний.
    const saved = repo.save.mock.calls[0][0] as { passwordHash: string };
    expect(saved.passwordHash).toBe(passwordHash);
    expect(repo.save).toHaveBeenCalledOnce();
  });

  it('чужой пользователь без admin → 403', async () => {
    const { svc } = makeSvc(fakeUser({ id: 6, role: 'user' }));
    let caught: unknown;
    try {
      await svc.update(6, { about: 'x' }, { id: 5, role: 'user' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ForbiddenException);
    expect((caught as HttpException).getStatus()).toBe(403);
  });

  it('admin меняет role любого пользователя', async () => {
    const { svc } = makeSvc(fakeUser({ id: 5, role: 'user' }));
    const res = await svc.update(5, { role: 'admin' }, { id: 1, role: 'admin' });
    expect(res!.role).toBe('admin');
  });

  it('admin сохраняет старое поведение: смена login с проверкой уникальности (409 при занятости)', async () => {
    const target = fakeUser({ id: 5, login: 'old@test.local' });
    const taken = fakeUser({ id: 8, login: 'busy@test.local' });
    const { svc } = makeSvc(target, {
      findOne: vi.fn(async ({ where }: { where: { id?: number; login?: string } }) =>
        where.login ? taken : target,
      ),
    });
    let caught: unknown;
    try {
      await svc.update(5, { login: 'busy@test.local' }, { id: 1, role: 'admin' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ConflictException);
  });
});

// ── POST/DELETE /users — только admin ──────────────────────────────────

describe('POST/DELETE /users — AdminGuard (фикс task07)', () => {
  function guardCtx(user: unknown): ExecutionContext {
    return {
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
  }

  it('AdminGuard: role=user → ForbiddenException (403), role=admin → true', () => {
    const guard = new AdminGuard();
    expect(() => guard.canActivate(guardCtx({ id: 2, role: 'user' }))).toThrow(
      ForbiddenException,
    );
    expect(() => guard.canActivate(guardCtx(undefined))).toThrow(ForbiddenException);
    expect(guard.canActivate(guardCtx({ id: 1, role: 'admin' }))).toBe(true);
  });

  it('wiring контроллера: у create/remove есть JwtAuthGuard+AdminGuard, у update — только JwtAuthGuard (владелец разрешён сервисом)', () => {
    const guardsOf = (method: keyof UsersController) =>
      Reflect.getMetadata(GUARDS_METADATA, UsersController.prototype[method]) as unknown[];
    expect(guardsOf('create')).toEqual([JwtAuthGuard, AdminGuard]);
    expect(guardsOf('remove')).toEqual([JwtAuthGuard, AdminGuard]);
    expect(guardsOf('update')).toEqual([JwtAuthGuard]);
  });
});

// ── Создание юзера: email обязателен ───────────────────────────────────

describe('CreateUserDto + UsersService.create — email (фикс task07)', () => {
  it('DTO: без email — ошибка валидации; с email — проходит', () => {
    const withoutEmail = plainToInstance(CreateUserDto, {
      login: 'newbie',
      password: 'pass1234',
    });
    expect(validateSync(withoutEmail).map((e) => e.property)).toContain('email');

    const withEmail = plainToInstance(CreateUserDto, {
      login: 'newbie',
      password: 'pass1234',
      email: 'new@test.local',
      role: 'user',
    });
    expect(validateSync(withEmail)).toHaveLength(0);
  });

  it('create() пишет email в пользователя', async () => {
    const { svc, repo } = makeSvc(null, {
      findOne: vi.fn(async () => null), // нет ни логина, ни email
    });
    const created = await svc.create({
      login: 'newbie',
      password: 'pass1234',
      role: 'user',
      email: 'new@test.local',
    });
    expect(created.email).toBe('new@test.local');
    expect(created.role).toBe('user');
    expect(repo.save).toHaveBeenCalledOnce();
  });

  it('create(): дубликат email → 409', async () => {
    const existing = fakeUser({ id: 9, email: 'dup@test.local' });
    const { svc } = makeSvc(null, {
      findOne: vi.fn(async ({ where }: { where: { login?: string; email?: string } }) =>
        where.email ? existing : null,
      ),
    });
    let caught: unknown;
    try {
      await svc.create({ login: 'other', password: 'pass1234', email: 'dup@test.local' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ConflictException);
  });

  it('UpdateUserDto содержит profile-поля владельца (about/avatarFileId)', () => {
    const dto = plainToInstance(UpdateUserDto, { about: 'о себе', avatarFileId: 42 });
    expect(dto.about).toBe('о себе');
    expect(dto.avatarFileId).toBe(42);
    expect(validateSync(dto)).toHaveLength(0);
  });
});