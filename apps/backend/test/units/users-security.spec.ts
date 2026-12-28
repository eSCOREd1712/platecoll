import { describe, expect, it, vi, beforeAll } from 'vitest';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { UsersService } from '../../src/users/users.service';
import { UsersController } from '../../src/users/users.controller';
import { CreateUserDto } from '../../src/users/dto/create-user.dto';
import { UpdateUserDto } from '../../src/users/dto/update-user.dto';
import { AdminGuard } from '../../src/auth/admin.guard';
import { JwtAuthGuard } from '../../src/auth/jwt-auth.guard';
import { AuthService, generateTempPassword } from '../../src/auth/auth.service';
import { AuditService } from '../../src/audit/audit.service';
import { passwordResetTemplate } from '../../src/mailer/templates';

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
  // TranslationService — стаб: about ставится в очередь автоперевода при update.
  const translations = { scheduleTranslate: vi.fn() };
  return { svc: new UsersService(repo, translations as never), translations, repo };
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

// ── DELETE /users/:id — запрет самоудаления ───────────────────────────

describe('DELETE /users/:id (контроллер) — самоудаление запрещено', () => {
  function makeCtrlRemove() {
    const usersService = { remove: vi.fn(async () => undefined) } as unknown as UsersService;
    const authService = {} as unknown as AuthService;
    const audit = { log: vi.fn(async () => undefined) } as unknown as AuditService;
    return { ctrl: new UsersController(usersService, authService, audit), usersService, audit };
  }

  it('admin удаляет СВОЮ учётку → BadRequestException(400); delete и аудит не вызываются', async () => {
    const { ctrl, usersService, audit } = makeCtrlRemove();
    let caught: unknown;
    try {
      await ctrl.remove('7', { user: { id: 7 } });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(BadRequestException);
    expect((caught as HttpException).getStatus()).toBe(400);
    expect(usersService.remove).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it('admin удаляет ДРУГОГО админа → ок: delete вызван, delete_user в аудите', async () => {
    const { ctrl, usersService, audit } = makeCtrlRemove();
    await ctrl.remove('9', { user: { id: 7 } });
    expect(usersService.remove).toHaveBeenCalledWith(9);
    expect(audit.log).toHaveBeenCalledWith(7, 'delete_user', 'user', 9);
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

  it('UpdateUserDto: email опционален; невалидный формат → ошибка валидации', () => {
    expect(validateSync(plainToInstance(UpdateUserDto, { login: 'x' }))).toHaveLength(0);
    const bad = plainToInstance(UpdateUserDto, { email: 'not-an-email' });
    expect(validateSync(bad).map((e) => e.property)).toContain('email');
    expect(validateSync(plainToInstance(UpdateUserDto, { email: 'new@test.local' }))).toHaveLength(0);
  });
});

// ── Смена email админом (страница пользователей): verified-сброс + activation-письмо ──

describe('UsersService.update — смена email (админ)', () => {
  it('новый email сохраняется, emailVerified сбрасывается в false', async () => {
    const target = fakeUser({ id: 5, email: 'old@test.local', emailVerified: true });
    const { svc, repo } = makeSvc(target, {
      findOne: vi.fn(async ({ where }: { where: { id?: number; email?: string } }) =>
        where.email ? null : target,
      ),
    });
    const res = await svc.update(5, { email: 'new@test.local' }, { id: 1, role: 'admin' });
    expect(res!.email).toBe('new@test.local');
    expect(res!.emailVerified).toBe(false);
    const saved = repo.save.mock.calls[0][0] as { email: string; emailVerified: boolean };
    expect(saved.email).toBe('new@test.local');
    expect(saved.emailVerified).toBe(false);
  });

  it('email занят другим пользователем → 409, сохранение не происходит', async () => {
    const target = fakeUser({ id: 5, email: 'old@test.local' });
    const busyOwner = fakeUser({ id: 8, email: 'busy@test.local' });
    const { svc, repo } = makeSvc(target, {
      findOne: vi.fn(async ({ where }: { where: { id?: number; email?: string } }) =>
        where.email ? busyOwner : target,
      ),
    });
    let caught: unknown;
    try {
      await svc.update(5, { email: 'busy@test.local' }, { id: 1, role: 'admin' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('тот же email, что и текущий → no-op: emailVerified остаётся true, без 409', async () => {
    const target = fakeUser({ id: 5, email: 'same@test.local', emailVerified: true });
    const { svc, repo } = makeSvc(target);
    const res = await svc.update(5, { email: 'same@test.local' }, { id: 1, role: 'admin' });
    expect(res!.email).toBe('same@test.local');
    expect(res!.emailVerified).toBe(true);
    // Проверка занятости не вызывалась: адрес не менялся.
    expect(repo.findOne).toHaveBeenCalledOnce(); // только поиск пользователя по id
  });
});

describe('PATCH /users/:id (контроллер) — activation-письмо при смене email', () => {
  function makeCtrl(o: {
    before?: unknown | null;
    updated?: unknown | null;
    activation?: ReturnType<typeof vi.fn>;
  }) {
    const usersService = {
      findOne: vi.fn(async () => o.before ?? null),
      update: vi.fn(async () => o.updated ?? null),
    } as unknown as UsersService;
    const authService = {
      issueAndSendActivation: o.activation ?? vi.fn(async () => undefined),
    } as unknown as AuthService;
    const audit = { log: vi.fn(async () => undefined) } as unknown as AuditService;
    return { ctrl: new UsersController(usersService, authService, audit) };
  }

  it('email изменился → issueAndSendActivation получен обновлённый юзер (новый email)', async () => {
    const activation = vi.fn(
      async (_user: { id: number; email: string }, _lang: 'ru' | 'en') => undefined,
    );
    const { ctrl } = makeCtrl({
      before: fakeUser({ id: 5, email: 'old@test.local' }),
      updated: fakeUser({ id: 5, email: 'new@test.local', emailVerified: false }),
      activation,
    });
    const res = await ctrl.update('5', { email: 'new@test.local' }, { user: { id: 1, role: 'admin' } });
    expect(res).not.toBeNull();
    expect(activation).toHaveBeenCalledOnce();
    expect((activation.mock.calls[0]![0] as { email: string }).email).toBe('new@test.local');
  });

  it('email не изменился → письмо не отправляется', async () => {
    const activation = vi.fn(async () => undefined);
    const { ctrl } = makeCtrl({
      before: fakeUser({ id: 5, email: 'same@test.local' }),
      updated: fakeUser({ id: 5, email: 'same@test.local', emailVerified: true }),
      activation,
    });
    await ctrl.update('5', { email: 'same@test.local' }, { user: { id: 1, role: 'admin' } });
    expect(activation).not.toHaveBeenCalled();
  });

  it('сбой отправки письма мутацию не откатывает (ответ возвращается)', async () => {
    const { ctrl } = makeCtrl({
      before: fakeUser({ id: 5, email: 'old@test.local' }),
      updated: fakeUser({ id: 5, email: 'new@test.local', emailVerified: false }),
      activation: vi.fn(async () => {
        throw new Error('smtp down');
      }),
    });
    const res = await ctrl.update('5', { email: 'new@test.local' }, { user: { id: 1, role: 'admin' } });
    expect(res!.email).toBe('new@test.local');
  });
});

// ── Фича «сброс пароля админом + принудительная смена» ────────────────

describe('generateTempPassword — временный пароль', () => {
  it('12 символов из алфавита без двусмысленных (0/O, 1/l/I), значения различаются', () => {
    const a = generateTempPassword();
    const b = generateTempPassword();
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
    expect(b).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
    expect(a).not.toBe(b);
  });
});

describe('UsersService.applyPasswordReset — сброс пароля админом', () => {
  it('хэш от temp-пароля, mustChangePassword=true, tokenVersion++', async () => {
    const target = fakeUser({ id: 5, tokenVersion: 2, mustChangePassword: false });
    const { svc, repo } = makeSvc(target);
    await svc.applyPasswordReset(5, 'TempPass123');
    const saved = repo.save.mock.calls[0][0] as {
      passwordHash: string;
      mustChangePassword: boolean;
      tokenVersion: number;
    };
    expect(saved.mustChangePassword).toBe(true);
    expect(saved.tokenVersion).toBe(3);
    expect(await bcrypt.compare('TempPass123', saved.passwordHash)).toBe(true);
    // Старый пароль больше не работает.
    expect(await bcrypt.compare(passwordHash, saved.passwordHash)).toBe(false);
  });

  it('несуществующий пользователь → NotFoundException', async () => {
    const { svc } = makeSvc(null);
    await expect(svc.applyPasswordReset(99, 'TempPass123')).rejects.toThrow(NotFoundException);
  });
});

describe('UsersService.changePassword — принудительная смена после сброса', () => {
  it('mustChangePassword=true: флаг сбрасывается, tokenVersion++ (инвалидируются все токены, включая текущий)', async () => {
    const target = fakeUser({ id: 5, tokenVersion: 1, mustChangePassword: true });
    const { svc, repo } = makeSvc(target, { update: vi.fn(async () => ({ affected: 1 })) });
    await svc.changePassword(5, 'owner-pass1', 'newpass1');
    const patch = repo.update.mock.calls[0][1] as Record<string, unknown>;
    expect(patch.mustChangePassword).toBe(false);
    expect(patch.tokenVersion).toBe(2);
    expect(await bcrypt.compare('newpass1', patch.passwordHash as string)).toBe(true);
  });

  it('обычная смена (без флага): только passwordHash — токен сессии живёт', async () => {
    const target = fakeUser({ id: 5, tokenVersion: 1, mustChangePassword: false });
    const { svc, repo } = makeSvc(target, { update: vi.fn(async () => ({ affected: 1 })) });
    await svc.changePassword(5, 'owner-pass1', 'newpass1');
    const patch = repo.update.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(['passwordHash']);
  });

  it('неверный текущий пароль → UnauthorizedException, обновление не происходит', async () => {
    const target = fakeUser({ id: 5 });
    const { svc, repo } = makeSvc(target, { update: vi.fn(async () => ({ affected: 1 })) });
    await expect(svc.changePassword(5, 'wrong-pass', 'newpass1')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(repo.update).not.toHaveBeenCalled();
  });
});

describe('jwt tokenVersion — AuthService.validateJwtPayload', () => {
  function authSvcWith(user: unknown | null) {
    const usersService = { findByLogin: vi.fn(async () => user) };
    return new AuthService(
      usersService as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('tokenVersion совпадает → пользователь возвращён', async () => {
    const svc = authSvcWith(fakeUser({ id: 5, tokenVersion: 3 }));
    const user = await svc.validateJwtPayload({ sub: 5, login: 'u@test.local', tokenVersion: 3 });
    expect(user).toBeTruthy();
  });

  it('старая версия токена (пароль сменили/сброс был) → null → JwtStrategy даёт 401', async () => {
    const svc = authSvcWith(fakeUser({ id: 5, tokenVersion: 3 }));
    expect(
      await svc.validateJwtPayload({ sub: 5, login: 'u@test.local', tokenVersion: 2 }),
    ).toBeNull();
  });

  it('токен без поля tokenVersion + версия пользователя 0 → пропущен (обратная совместимость)', async () => {
    const svc = authSvcWith(fakeUser({ id: 5, tokenVersion: 0 }));
    expect(await svc.validateJwtPayload({ sub: 5, login: 'u@test.local' })).toBeTruthy();
  });

  it('токен без версии, но пользователя уже поднимали (version>0) → null', async () => {
    const svc = authSvcWith(fakeUser({ id: 5, tokenVersion: 1 }));
    expect(await svc.validateJwtPayload({ sub: 5, login: 'u@test.local' })).toBeNull();
  });
});

describe('AuthService.validateLogin — tokenVersion в payload + флаг mustChangePassword', () => {
  it('payload подписи содержит tokenVersion; ответ отдаёт флаг', async () => {
    const user = fakeUser({
      id: 5,
      emailVerified: true,
      tokenVersion: 4,
      mustChangePassword: true,
    });
    const usersService = { findByLogin: vi.fn(async () => user) };
    const jwtService = { sign: vi.fn((p: Record<string, unknown>) => `signed:${p.tokenVersion}`) };
    const svc = new AuthService(
      usersService as never,
      jwtService as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const res = await svc.validateLogin({ login: 'u@test.local', password: 'owner-pass1' });
    expect(res.access_token).toBe('signed:4');
    expect(res.mustChangePassword).toBe(true);
  });

  it('без сброса → mustChangePassword=false', async () => {
    const user = fakeUser({ id: 5, emailVerified: true, tokenVersion: 0, mustChangePassword: false });
    const usersService = { findByLogin: vi.fn(async () => user) };
    const svc = new AuthService(
      usersService as never,
      { sign: vi.fn(() => 'jwt') } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const res = await svc.validateLogin({ login: 'u@test.local', password: 'owner-pass1' });
    expect(res.mustChangePassword).toBe(false);
  });
});

describe('AuthService.resetUserPassword — письмо первым, смена пароля потом', () => {
  function makeResetSvc(o: { user?: unknown | null; mailThrows?: boolean } = {}) {
    const calls: string[] = [];
    const defaultUser = o.user === undefined ? fakeUser({ id: 5, email: 'u@test.local' }) : o.user;
    const usersService = {
      findOne: vi.fn(async () => {
        calls.push('findOne');
        return defaultUser;
      }),
      applyPasswordReset: vi.fn(async () => {
        calls.push('apply');
      }),
    };
    const mailer = {
      sendPasswordReset: vi.fn(async () => {
        calls.push('mail');
        if (o.mailThrows) throw new Error('smtp down');
      }),
    };
    const svc = new AuthService(
      usersService as never,
      {} as never,
      {} as never,
      mailer as never,
      {} as never,
    );
    return { svc, usersService, mailer, calls };
  }

  it('письмо уходит ДО смены пароля; applyPasswordReset получает тот же temp-пароль', async () => {
    const { svc, usersService, mailer, calls } = makeResetSvc();
    await svc.resetUserPassword(5);
    expect(calls).toEqual(['findOne', 'mail', 'apply']);
    const [, temp] = mailer.sendPasswordReset.mock.calls[0] as unknown as [string, string];
    expect(temp).toMatch(/^[A-HJ-NP-Za-km-z2-9]{12}$/);
    const appliedTemp = (usersService.applyPasswordReset.mock.calls[0] as unknown as [
      number,
      string,
    ])[1];
    expect(appliedTemp).toBe(temp);
  });

  it('сбой отправки письма → пароль НЕ тронут (applyPasswordReset не вызывался)', async () => {
    const { svc, usersService, calls } = makeResetSvc({ mailThrows: true });
    await expect(svc.resetUserPassword(5)).rejects.toThrow('smtp down');
    expect(usersService.applyPasswordReset).not.toHaveBeenCalled();
    expect(calls).toEqual(['findOne', 'mail']);
  });

  it('у пользователя нет email → BadRequestException (временный пароль некуда слать)', async () => {
    const { svc, usersService } = makeResetSvc({ user: fakeUser({ id: 5, email: null }) });
    await expect(svc.resetUserPassword(5)).rejects.toThrow(BadRequestException);
    expect(usersService.applyPasswordReset).not.toHaveBeenCalled();
  });

  it('пользователь не найден → NotFoundException', async () => {
    const { svc } = makeResetSvc({ user: null });
    await expect(svc.resetUserPassword(99)).rejects.toThrow(NotFoundException);
  });
});

describe('POST /users/:id/reset-password (контроллер)', () => {
  it('wiring: JwtAuthGuard+AdminGuard (только админ, без тела)', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      UsersController.prototype.resetPassword,
    ) as unknown[];
    expect(guards).toEqual([JwtAuthGuard, AdminGuard]);
  });

  it('вызывает resetUserPassword(id, accept-language) и пишет аудит update_user_password_reset', async () => {
    const reset = vi.fn(async () => undefined);
    const auditLog = vi.fn(async () => undefined);
    const usersService = { findOne: vi.fn(async () => fakeUser({ id: 5 })) } as unknown as UsersService;
    const authService = { resetUserPassword: reset } as unknown as AuthService;
    const ctrl = new UsersController(
      usersService,
      authService,
      { log: auditLog } as unknown as AuditService,
    );
    const res = await ctrl.resetPassword('5', {
      user: { id: 1 },
      headers: { 'accept-language': 'en' },
    });
    expect(res.message).toContain('email');
    expect(reset).toHaveBeenCalledWith(5, 'en');
    expect(auditLog).toHaveBeenCalledWith(1, 'update_user_password_reset', 'user', 5);
  });
});

describe('passwordResetTemplate — письмо со временным паролем', () => {
  it('RU/EN содержат временный пароль одной строкой (e2e извлекает из текста)', () => {
    const ru = passwordResetTemplate('ru', 'Abcdefghij23');
    expect(ru.text).toContain('Временный пароль: Abcdefghij23');
    const en = passwordResetTemplate('en', 'Abcdefghij23');
    expect(en.text).toContain('Temporary password: Abcdefghij23');
  });
});