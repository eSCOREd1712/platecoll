import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { AuthService } from '../../src/auth/auth.service';
import { UsersService } from '../../src/users/users.service';
import { UsersController } from '../../src/users/users.controller';
import { emailVerificationRequired } from '../../src/env';
import type { CreateUserDto } from '../../src/users/dto/create-user.dto';
import type { UpdateUserDto } from '../../src/users/dto/update-user.dto';

/**
 * Unit-тесты переключателя EMAIL_VERIFICATION_REQUIRED (задача A2):
 * оба значения на уровне модуля (фиктивный process.env, без БД и сети):
 * - парсинг env (default true; отключение только явным 'false');
 * - auth.register: false → юзер через createRegistered Verified + БЕЗ письма;
 *   true → письмо активации, как раньше (полное покрытие — auth-activate.spec);
 * - UsersService.createRegistered / create: false → emailVerified=true;
 * - админ-создание POST /users и смена email (PATCH): false → письма нет;
 * - вход (validateLogin, 403) не менялся — не тестируется здесь сознательно.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const PASSWORD = 'test1234!';
const ORIG_FLAG = process.env.EMAIL_VERIFICATION_REQUIRED;

beforeEach(() => {
  delete process.env.EMAIL_VERIFICATION_REQUIRED;
});

afterEach(() => {
  if (ORIG_FLAG === undefined) {
    delete process.env.EMAIL_VERIFICATION_REQUIRED;
  } else {
    process.env.EMAIL_VERIFICATION_REQUIRED = ORIG_FLAG;
  }
});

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
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

// ── Парсинг env ────────────────────────────────────────────────────────

describe('emailVerificationRequired — парсинг env', () => {
  it('не задано / пусто → true (текущее поведение по умолчанию)', () => {
    delete process.env.EMAIL_VERIFICATION_REQUIRED;
    expect(emailVerificationRequired()).toBe(true);
    process.env.EMAIL_VERIFICATION_REQUIRED = '';
    expect(emailVerificationRequired()).toBe(true);
  });

  it("'true' / 'TRUE' → true", () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'true';
    expect(emailVerificationRequired()).toBe(true);
    process.env.EMAIL_VERIFICATION_REQUIRED = 'TRUE';
    expect(emailVerificationRequired()).toBe(true);
  });

  it("'false' / 'False' → false (временное отключение верификации)", () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    expect(emailVerificationRequired()).toBe(false);
    process.env.EMAIL_VERIFICATION_REQUIRED = 'False';
    expect(emailVerificationRequired()).toBe(false);
  });

  it('любое другое значение → true (отключение только явным "false")', () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = '0';
    expect(emailVerificationRequired()).toBe(true);
    process.env.EMAIL_VERIFICATION_REQUIRED = 'no';
    expect(emailVerificationRequired()).toBe(true);
  });
});

// ── AuthService.register ───────────────────────────────────────────────

function makeRegisterMocks() {
  const usersService = {
    createRegistered: vi.fn(async (input: { login: string; email: string }) =>
      fakeUser({ login: input.login, email: input.email }),
    ),
    findByLogin: vi.fn(async () => null),
    findByEmail: vi.fn(async () => null),
    setEmailVerified: vi.fn(async () => undefined),
  };
  const activationRepo: AnyRepo = {
    delete: vi.fn(async () => ({ affected: 0 })),
    save: vi.fn(async (x: unknown) => x),
    create: vi.fn((x: unknown) => x),
    findOne: vi.fn(async () => null),
  };
  const mailer = { sendActivation: vi.fn(async () => ({ mode: 'console' as const })) };
  const svc = new AuthService(
    usersService as never,
    { sign: vi.fn(() => 'jwt') } as never,
    activationRepo,
    mailer as never,
    {} as never,
  );
  return { svc, usersService, activationRepo, mailer };
}

describe('AuthService.register — флаг верификации', () => {
  it('EMAIL_VERIFICATION_REQUIRED=false → пользователь создан (verified в createRegistered), письмо НЕ отправляется', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const { svc, usersService, activationRepo, mailer } = makeRegisterMocks();

    const res = await svc.register({ email: 'user@test.local', password: PASSWORD }, 'ru-RU');

    expect(usersService.createRegistered).toHaveBeenCalledOnce();
    // Токен активации не выпускается, письмо не уходит (verified ставит createRegistered).
    expect(activationRepo.delete).not.toHaveBeenCalled();
    expect(activationRepo.save).not.toHaveBeenCalled();
    expect(mailer.sendActivation).not.toHaveBeenCalled();
    // Ответ формы не меняется: message + user (фронт не трогаем).
    expect(res.message).toContain('Регистрация завершена');
    expect(res.user).toEqual({ id: 7, login: 'user@test.local', email: 'user@test.local' });
  });

  it('EMAIL_VERIFICATION_REQUIRED=true → письмо активации, как раньше', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'true';
    const { svc, activationRepo, mailer } = makeRegisterMocks();

    await svc.register({ email: 'user@test.local', password: PASSWORD }, 'ru-RU');

    expect(activationRepo.save).toHaveBeenCalledOnce();
    expect(mailer.sendActivation).toHaveBeenCalledOnce();
  });
});

// ── UsersService.createRegistered / create ─────────────────────────────

function makeUsersSvc(o: { byLoginOrEmail?: AnyRepo | null } = {}) {
  const repo: AnyRepo = {
    findOne: o.byLoginOrEmail ?? vi.fn(async () => null), // дубликатов нет
    create: vi.fn((x: unknown) => ({ ...(x as object) })),
    save: vi.fn(async (x: unknown) => ({ ...(x as object), id: 1 })),
    update: vi.fn(async () => ({ affected: 1 })),
  };
  return { svc: new UsersService(repo), repo };
}

describe('UsersService.createRegistered — флаг верификации', () => {
  it('по умолчанию (true) → emailVerified=false (как раньше)', async () => {
    const { svc, repo } = makeUsersSvc();
    const user = await svc.createRegistered({
      login: 'a@test.local',
      email: 'a@test.local',
      password: PASSWORD,
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: false }),
    );
    expect(user.emailVerified).toBe(false);
  });

  it('false → создаётся сразу emailVerified=true', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const { svc, repo } = makeUsersSvc();
    const user = await svc.createRegistered({
      login: 'a@test.local',
      email: 'a@test.local',
      password: PASSWORD,
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: true }),
    );
    expect(user.emailVerified).toBe(true);
  });
});

describe('UsersService.create (админ-создание) — флаг верификации', () => {
  it('с email при false → emailVerified=true', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const { svc, repo } = makeUsersSvc();
    await svc.create({ login: 'new', password: PASSWORD, role: 'user', email: 'n@test.local' });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: true }),
    );
  });

  it('с email по умолчанию → emailVerified=false (письмо шлёт контроллер)', async () => {
    const { svc, repo } = makeUsersSvc();
    await svc.create({ login: 'new', password: PASSWORD, role: 'user', email: 'n@test.local' });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: false }),
    );
  });

  it('без email (seed/CLI-админ) → false независимо от флага (поведение не менялось)', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const { svc, repo } = makeUsersSvc();
    await svc.create({ login: 'root', password: PASSWORD, role: 'admin' });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ emailVerified: false }),
    );
  });
});

// ── Смена email админом (PATCH → changeEmail) ──────────────────────────

describe('UsersService.update — смена email админом при false', () => {
  it('EMAIL_VERIFICATION_REQUIRED=false → адрес остаётся подтверждённым (иначе вход заблокировал бы клика по несуществующей ссылке)', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const existing = fakeUser({ id: 5, email: 'old@test.local', emailVerified: true });
    const repo: AnyRepo = {
      // where.id → существующий юзер; where.email → занятых нет
      findOne: vi.fn(async ({ where }: { where: { id?: number; email?: string } }) =>
        where.id !== undefined ? { ...existing } : null,
      ),
      save: vi.fn(async (x: unknown) => x),
      update: vi.fn(async () => ({ affected: 1 })),
    };
    const svc = new UsersService(repo);

    const res = await svc.update(5, { email: 'new@test.local' } as UpdateUserDto, {
      id: 1,
      role: 'admin',
    });

    expect(res!.email).toBe('new@test.local');
    expect(res!.emailVerified).toBe(true);
  });

  it('по умолчанию → новый адрес неподтверждён (как раньше)', async () => {
    const existing = fakeUser({ id: 5, email: 'old@test.local', emailVerified: true });
    const repo: AnyRepo = {
      findOne: vi.fn(async ({ where }: { where: { id?: number; email?: string } }) =>
        where.id !== undefined ? { ...existing } : null,
      ),
      save: vi.fn(async (x: unknown) => x),
      update: vi.fn(async () => ({ affected: 1 })),
    };
    const svc = new UsersService(repo);

    const res = await svc.update(5, { email: 'new@test.local' } as UpdateUserDto, {
      id: 1,
      role: 'admin',
    });

    expect(res!.emailVerified).toBe(false);
  });
});

// ── UsersController: POST /users и PATCH :id ───────────────────────────

function makeCtrlMocks(created: Record<string, unknown> = {}) {
  const usersService = {
    create: vi.fn(async () => fakeUser({ id: 3, ...created })),
    findOne: vi.fn(async () => null),
    update: vi.fn(async () => fakeUser({ id: 5, ...created })),
  };
  const authService = { issueAndSendActivation: vi.fn(async () => undefined) };
  const audit = { log: vi.fn(async () => undefined) };
  const ctrl = new UsersController(
    usersService as never,
    authService as never,
    audit as never,
  );
  return { ctrl, usersService, authService, audit };
}

describe('POST /users (админ-создание) — флаг верификации', () => {
  const dto = {
    login: 'new',
    password: PASSWORD,
    email: 'n@test.local',
    role: 'user' as const,
  };

  it('false → юзер создан, activation-письмо НЕ отправляется', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const { ctrl, usersService, authService } = makeCtrlMocks({
      email: 'n@test.local',
      emailVerified: true,
    });

    const res = await ctrl.create(dto as CreateUserDto, { user: { id: 1 } });

    expect(usersService.create).toHaveBeenCalledOnce();
    expect(authService.issueAndSendActivation).not.toHaveBeenCalled();
    expect(res.email).toBe('n@test.local');
  });

  it('по умолчанию → письмо активации отправляется (как раньше)', async () => {
    const { ctrl, authService } = makeCtrlMocks();

    await ctrl.create(dto as CreateUserDto, { user: { id: 1 } });

    expect(authService.issueAndSendActivation).toHaveBeenCalledOnce();
  });
});

describe('PATCH /users/:id (смена email) — флаг верификации', () => {
  it('false → письмо НЕ отправляется даже при фактической смене адреса', async () => {
    process.env.EMAIL_VERIFICATION_REQUIRED = 'false';
    const before = fakeUser({ id: 5, email: 'old@test.local' });
    const updated = fakeUser({ id: 5, email: 'new@test.local', emailVerified: true });
    const usersService = {
      findOne: vi.fn(async () => before),
      update: vi.fn(async () => updated),
    };
    const authService = { issueAndSendActivation: vi.fn(async () => undefined) };
    const ctrl = new UsersController(
      usersService as never,
      authService as never,
      { log: vi.fn(async () => undefined) } as never,
    );

    const res = await ctrl.update('5', { email: 'new@test.local' } as UpdateUserDto, {
      user: { id: 1, role: 'admin' },
    });

    expect(res!.email).toBe('new@test.local');
    expect(authService.issueAndSendActivation).not.toHaveBeenCalled();
  });
});