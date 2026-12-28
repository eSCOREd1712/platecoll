import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthService } from '../../src/auth/auth.service';
import { AuthController } from '../../src/auth/auth.controller';
import { JwtAuthGuard } from '../../src/auth/jwt-auth.guard';

/**
 * Unit GET /api/auth/me (гейтинг админ-панели по роли):
 * - getProfile: минимальный профиль { id, login, role, emailVerified };
 *   роль — из СВЕЖЕГО чтения БД (usersService.findOne), а не из токена;
 * - id из токена может быть строкой (JWT sub) — парсится;
 * - юзер удалён между выдачей токена и запросом → 401;
 * - wiring: getMe под JwtAuthGuard и делегирует AuthService.getProfile.
 * Моки сервисов, без БД и сети (как auth-activate.spec.ts).
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function fakeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    login: 'user@test.local',
    passwordHash: 'hash',
    role: 'user',
    email: 'user@test.local',
    emailVerified: false,
    avatarFileId: null,
    about: null,
    tokenVersion: 0,
    mustChangePassword: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeSvc(user: unknown | null) {
  const usersService: AnyRepo = { findOne: vi.fn(async () => user) };
  const svc = new AuthService(
    usersService as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { svc, usersService };
}

describe('GET /auth/me — AuthService.getProfile (роль из БД)', () => {
  it('role=admin в БД → профиль.role=admin ( findOne вызван с id из токена)', async () => {
    const { svc, usersService } = makeSvc(
      fakeUser({ id: 42, login: 'admin', role: 'admin', emailVerified: true }),
    );
    const profile = await svc.getProfile(42);
    expect(usersService.findOne).toHaveBeenCalledWith(42);
    expect(profile).toEqual({
      id: 42,
      login: 'admin',
      role: 'admin',
      emailVerified: true,
    });
  });

  it('обычный юзер → role=user, emailVerified из БД (минимальный профиль, без passwordHash)', async () => {
    const { svc } = makeSvc(fakeUser({ role: 'user', emailVerified: false }));
    const profile = await svc.getProfile(7);
    expect(profile.role).toBe('user');
    expect(profile.emailVerified).toBe(false);
    expect(profile).not.toHaveProperty('passwordHash');
  });

  it('id из токена — строка (JWT sub) → парсится в число', async () => {
    const { svc, usersService } = makeSvc(fakeUser({ id: 9 }));
    const profile = await svc.getProfile('9');
    expect(usersService.findOne).toHaveBeenCalledWith(9);
    expect(profile.id).toBe(9);
  });

  it('юзер удалён (findOne=null) → UnauthorizedException (401)', async () => {
    const { svc } = makeSvc(null);
    await expect(svc.getProfile(7)).rejects.toThrow(UnauthorizedException);
  });
});

describe('GET /auth/me — wiring контроллера', () => {
  it('getMe под JwtAuthGuard (роут не публичный)', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AuthController.prototype.getMe,
    ) as unknown[];
    expect(guards).toEqual([JwtAuthGuard]);
  });

  it('getMe делегирует AuthService.getProfile(req.user.id)', async () => {
    const profile = { id: 1, login: 'x', role: 'user' as const, emailVerified: false };
    const getProfile = vi.fn(async () => profile);
    const ctrl = new AuthController({ getProfile } as unknown as AuthService);
    const res = await ctrl.getMe({ user: { id: 1 } });
    expect(getProfile).toHaveBeenCalledWith(1);
    expect(res).toBe(profile);
  });
});