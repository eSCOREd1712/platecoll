import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as bcrypt from 'bcrypt';
import { HttpException } from '@nestjs/common';
import { AuthService } from '../../src/auth/auth.service';
import { RequestThrottleService, ThrottleGuard } from '../../src/auth/throttle';
import { MailerService } from '../../src/mailer/mailer.service';
import { resolveLang, activationTemplate } from '../../src/mailer/templates';
import type { ExecutionContext } from '@nestjs/common';
import { EmailActivationEntity } from '../../src/auth/email-activation.entity';
import { UserEntity } from '../../src/users/entities/user.entity';

/**
 * Unit-тесты регистрации/активации (задача 07): одноразовость токена,
 * истечение 24ч, повтор → 409 / просрочен → 410, вход неактивированного → 403,
 * throttle 5/мин, console-режим Mailer (механизм для e2e).
 * Моки репозиториев/почты, без БД и сети.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const PASSWORD = 'test1234!';
let passwordHash: string;

beforeAll(async () => {
  passwordHash = await bcrypt.hash(PASSWORD, 4); // низкая стоимость — скорость тестов
});

function fakeUser(overrides: Partial<UserEntity> = {}): UserEntity {
  return {
    id: 7,
    login: 'user@test.local',
    passwordHash,
    role: 'user',
    email: 'user@test.local',
    emailVerified: false,
    avatarFileId: null,
    about: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as UserEntity;
}

interface TxRow {
  id: number;
  userId: number;
  token: string;
  expiresAt: Date;
  usedAt: Date | null;
}

/**
 * Мок DataSource с семантикой транзакции: записи staging'ятся во время выполнения
 * callback и коммитятся (попадают в committed) ТОЛЬКО после его успешного
 * завершения; throw внутри → откат (ничего не коммитится). Это позволяет юнит-тестам
 * проверять атомарность «consume токена + emailVerified» без реальной БД.
 */
function makeTxDataSource(o: {
  row?: TxRow | null;
  updateAffected?: number;
  failUserUpdate?: boolean;
} = {}) {
  const committed: Array<{ table: 'activation' | 'user'; patch: Record<string, unknown> }> = [];
  const row = o.row ?? null;
  const manager = {
    update: vi.fn(
      async (
        entityCls: unknown,
        _criteria: unknown,
        _patch: Record<string, unknown>,
      ): Promise<{ affected: number }> => {
        if (entityCls === EmailActivationEntity) {
          return { affected: o.updateAffected ?? 1 };
        }
        if (o.failUserUpdate) throw new Error('setEmailVerified failed');
        return { affected: 1 };
      },
    ),
    findOne: vi.fn(async (): Promise<TxRow | null> => row),
  };
  interface ManagerLike {
    update(
      entityCls: unknown,
      criteria: unknown,
      patch: Record<string, unknown>,
    ): Promise<{ affected: number }>;
    findOne(): Promise<TxRow | null>;
  }
  const dataSource = {
    transaction: vi.fn(
      async (
        execute: (m: ManagerLike) => Promise<unknown>,
      ): Promise<unknown> => {
        const staged: typeof committed = [];
        const txManager: ManagerLike = {
          update: async (entityCls, criteria, patch) => {
            const r = await manager.update(entityCls, criteria, patch);
            staged.push({
              table: entityCls === EmailActivationEntity ? 'activation' : 'user',
              patch,
            });
            return r;
          },
          findOne: () => manager.findOne(),
        };
        const result = await execute(txManager); // throw → reject; staged discarded (rollback)
        committed.push(...staged); // commit
        return result;
      },
    ),
  };
  return { dataSource, committed, manager };
}

function makeAuth(o: {
  users?: Record<string, unknown>;
  activation?: Record<string, unknown>;
  mailer?: Record<string, unknown>;
  tx?: ReturnType<typeof makeTxDataSource>;
} = {}) {
  const usersService = {
    findByLogin: vi.fn(async () => null),
    findByEmail: vi.fn(async () => null),
    createRegistered: vi.fn(async (input: { login: string; email: string }) =>
      fakeUser({ login: input.login, email: input.email }),
    ),
    setEmailVerified: vi.fn(async () => undefined),
    ...o.users,
  };
  const jwtService = { sign: vi.fn(() => 'signed-jwt') };
  const activationRepo: AnyRepo = {
    findOne: vi.fn(async () => null),
    save: vi.fn(async (x: unknown) => x),
    // Задача 19 (S3): активация — условный UPDATE; по умолчанию «никто не опохнен».
    update: vi.fn(async () => ({ affected: 0 })),
    delete: vi.fn(async () => ({ affected: 0 })),
    create: vi.fn((x: unknown) => x),
    ...o.activation,
  };
  const mailer = {
    sendActivation: vi.fn(async () => ({ mode: 'console' as const })),
    ...o.mailer,
  };
  const tx = o.tx ?? makeTxDataSource();
  const svc = new AuthService(
    usersService as never,
    jwtService as never,
    activationRepo,
    mailer as never,
    tx.dataSource as never,
  );
  return { svc, usersService, jwtService, activationRepo, mailer, tx };
}

// ── Регистрация ────────────────────────────────────────────────────────

describe('POST /auth/register', () => {
  it('создаёт user (emailVerified=false), токен на 24ч и отправляет письмо', async () => {
    const { svc, usersService, activationRepo, mailer } = makeAuth();

    const res = await svc.register(
      { email: 'user@test.local', password: PASSWORD },
      'ru-RU,ru;q=0.9',
    );

    expect(usersService.createRegistered).toHaveBeenCalledWith({
      login: 'user@test.local', // логин по умолчанию = email
      email: 'user@test.local',
      password: PASSWORD,
    });
    // Один активный токен на пользователя: старые неиспользованные отзываются.
    expect(activationRepo.delete).toHaveBeenCalledTimes(1);
    // Ответ успеха: message + user {id, login, email} — БЕЗ emailVerified (минимальная форма).
    expect(res.user).toEqual({ id: 7, login: 'user@test.local', email: 'user@test.local' });

    const saved = activationRepo.save.mock.calls[0][0] as { token: string; expiresAt: Date };
    expect(saved.token).toMatch(/^[0-9a-f]{64}$/);
    const ttlHours = (saved.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(ttlHours).toBeGreaterThan(23.9);
    expect(ttlHours).toBeLessThanOrEqual(24);

    // Письмо: RU-шаблон, ссылка /activate/<token>.
    expect(mailer.sendActivation).toHaveBeenCalledTimes(1);
    const [to, url, lang] = mailer.sendActivation.mock.calls[0] as unknown as [
      string,
      string,
      string,
    ];
    expect(to).toBe('user@test.local');
    expect(lang).toBe('ru');
    expect(url).toContain(`/activate/${saved.token}`);
  });

  it('задача 19 (S4): повторная регистрация того же email → нейтральный ответ БЕЗ поля user, без письма и дубликата', async () => {
    const { ConflictException } = await import('@nestjs/common');
    const { svc, usersService, mailer, activationRepo } = makeAuth({
      users: {
        createRegistered: vi.fn(async () => {
          throw new ConflictException('Пользователь с таким email уже зарегистрирован');
        }),
        findByEmail: vi.fn(async () =>
          fakeUser({ id: 42, login: 'dup@test.local', email: 'dup@test.local' }),
        ),
      },
    });

    const res = await svc.register({ email: 'dup@test.local', password: PASSWORD });

    // Фикс дуальной проверки: ответ совпадает с успехом лишь по message — поля user НЕТ вовсе,
    // данные существующего аккаунта (id/login/emailVerified) не раскрываются.
    expect(res.message).toContain('Регистрация завершена');
    expect(Object.keys(res)).toEqual(['message']);
    expect(res.user).toBeUndefined();
    // Существующий аккаунт даже не ищется ( leak-proof: findByEmail не вызывается).
    expect(usersService.findByEmail).not.toHaveBeenCalled();
    // Дубликат не создаётся, токен не выпускается, письмо НЕ отправляется.
    expect(usersService.createRegistered).toHaveBeenCalledOnce();
    expect(mailer.sendActivation).not.toHaveBeenCalled();
    expect(activationRepo.delete).not.toHaveBeenCalled();
    expect(activationRepo.save).not.toHaveBeenCalled();
  });
});

// ── Активация ──────────────────────────────────────────────────────────

describe('GET /auth/activate/:token', () => {
  const freshToken = (): TxRow => ({
    id: 1,
    userId: 7,
    token: 'tok',
    expiresAt: new Date(Date.now() + 3_600_000), // ещё действует
    usedAt: null,
  });

  it('валидный токен → consume(usedAt) + emailVerified В ОДНОЙ транзакции (один коммит)', async () => {
    const { svc, usersService, tx } = makeAuth({ tx: makeTxDataSource({ row: freshToken() }) });

    const res = await svc.activate('tok');

    expect(res.message).toContain('подтверждён');
    // Два действия в порядке: условный UPDATE usedAt, затем emailVerified — один коммит.
    expect(tx.committed).toHaveLength(2);
    expect(tx.committed[0]?.table).toBe('activation');
    expect(tx.committed[0]?.patch).toHaveProperty('usedAt');
    expect(tx.committed[1]).toEqual({ table: 'user', patch: { emailVerified: true } });
    // Транзакция реально использована одна; UsersService.setEmailVerified (вне tx) НЕ вызывался.
    expect(tx.dataSource.transaction).toHaveBeenCalledOnce();
    expect(usersService.setEmailVerified).not.toHaveBeenCalled();
  });

  it('фикс дуальной проверки: сбой setEmailVerified → usedAt НЕ записался (rollback, токен не сожжён)', async () => {
    const { svc, tx } = makeAuth({
      tx: makeTxDataSource({ row: freshToken(), failUserUpdate: true }),
    });

    await expect(svc.activate('tok')).rejects.toThrow('setEmailVerified failed');
    // Обе попытки записи были (consume + verify), но при сбое внутри транзакции
    // всё откатилось: закоммичено ничего — usedAt НЕ записан, токен не сожжён.
    expect(tx.manager.update).toHaveBeenCalledTimes(2);
    expect(tx.committed).toHaveLength(0);
  });

  it('повторное использование (UPDATE не зацепил строку, usedAt проставлен) → 409, повторной активации нет', async () => {
    const { ConflictException } = await import('@nestjs/common');
    const { svc, tx } = makeAuth({
      tx: makeTxDataSource({ row: { ...freshToken(), usedAt: new Date() }, updateAffected: 0 }),
    });

    await expect(svc.activate('tok')).rejects.toThrow(ConflictException);
    try {
      await svc.activate('tok');
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(409);
    }
    expect(tx.committed).toHaveLength(0);
  });

  it('просроченный токен → 410', async () => {
    const { GoneException } = await import('@nestjs/common');
    const { svc } = makeAuth({
      tx: makeTxDataSource({
        row: { ...freshToken(), expiresAt: new Date(Date.now() - 1000) },
        updateAffected: 0,
      }),
    });

    await expect(svc.activate('tok')).rejects.toThrow(GoneException);
    try {
      await svc.activate('tok');
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(410);
    }
  });

  it('неизвестный токен → 404', async () => {
    const { NotFoundException } = await import('@nestjs/common');
    const { svc } = makeAuth({ tx: makeTxDataSource({ row: null, updateAffected: 0 }) });
    await expect(svc.activate('nope')).rejects.toThrow(NotFoundException);
  });
});

// ── Вход неактивированного ─────────────────────────────────────────────

describe('validateLogin (gate активации)', () => {
  it('email не подтверждён → 403 с подсказкой «подтвердите email»', async () => {
    const { ForbiddenException } = await import('@nestjs/common');
    const { svc, usersService } = makeAuth({
      users: { findByLogin: vi.fn(async () => fakeUser({ emailVerified: false })) },
    });

    await expect(
      svc.validateLogin({ login: 'user@test.local', password: PASSWORD }),
    ).rejects.toThrow(ForbiddenException);
    try {
      await svc.validateLogin({ login: 'user@test.local', password: PASSWORD });
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(403);
      expect((e as Error).message).toContain('одтвердите email');
    }
    expect(usersService.findByLogin).toHaveBeenCalled();
  });

  it('email подтверждён → токен выдаётся', async () => {
    const { svc, jwtService } = makeAuth({
      users: { findByLogin: vi.fn(async () => fakeUser({ emailVerified: true })) },
    });
    const res = await svc.validateLogin({ login: 'user@test.local', password: PASSWORD });
    expect(res.access_token).toBe('signed-jwt');
    expect(jwtService.sign).toHaveBeenCalled();
  });

  it('каркасный пользователь без email (админ из seed) → вход разрешён', async () => {
    const { svc } = makeAuth({
      users: { findByLogin: vi.fn(async () => fakeUser({ email: null, emailVerified: false })) },
    });
    const res = await svc.validateLogin({ login: 'admin', password: PASSWORD });
    expect(res.access_token).toBe('signed-jwt');
  });

  it('неверный пароль → 401 (даже до проверки активации)', async () => {
    const { UnauthorizedException } = await import('@nestjs/common');
    const { svc } = makeAuth({
      users: { findByLogin: vi.fn(async () => fakeUser({ emailVerified: false })) },
    });
    await expect(
      svc.validateLogin({ login: 'user@test.local', password: 'wrong-pass' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});

// ── Resend activation ──────────────────────────────────────────────────

describe('POST /auth/resend-activation', () => {
  it('отзывает старый токен, выпускает новый и отправляет письмо', async () => {
    const { svc, activationRepo, mailer } = makeAuth({
      users: { findByEmail: vi.fn(async () => fakeUser()) },
    });

    const res = await svc.resendActivation('user@test.local');

    expect(res.message).toContain('отправлено');
    expect(activationRepo.delete).toHaveBeenCalledTimes(1); // отзыв старых неиспользованных
    expect(mailer.sendActivation).toHaveBeenCalledTimes(1);
    const [, url] = mailer.sendActivation.mock.calls[0] as unknown as [unknown, string];
    expect(url).toMatch(/\/activate\/[0-9a-f]{64}/);
  });

  it('задача 19 (S4): email уже подтверждён и неизвестный email → тот же нейтральный 200-ответ, без письма', async () => {
    const OK_MESSAGE = 'Письмо с ссылкой активации отправлено';

    const verified = makeAuth({
      users: { findByEmail: vi.fn(async () => fakeUser({ emailVerified: true })) },
    });
    const resVerified = await verified.svc.resendActivation('user@test.local');
    expect(resVerified.message).toBe(OK_MESSAGE);
    expect(verified.mailer.sendActivation).not.toHaveBeenCalled();

    const missing = makeAuth(); // findByEmail → null
    const resMissing = await missing.svc.resendActivation('ghost@test.local');
    // Нейтральность: ответ байт-в-байт как при реальной отправке.
    expect(resMissing.message).toBe(OK_MESSAGE);
    expect(missing.mailer.sendActivation).not.toHaveBeenCalled();
  });
});

// ── Throttle 5/мин ─────────────────────────────────────────────────────

describe('RequestThrottleService / ThrottleGuard', () => {
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.THROTTLE_DISABLED;
  });

  it('5 запросов разрешены, 6-й — отказ; окно сбрасывается через минуту', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const svc = new RequestThrottleService();
    const key = 'login:127.0.0.1:user@test.local';

    for (let i = 0; i < 5; i++) expect(svc.check(key)).toBe(true);
    expect(svc.check(key)).toBe(false); // 6-й за минуту — отказ

    vi.advanceTimersByTime(60_001);
    expect(svc.check(key)).toBe(true); // новое окно
  });

  it('разные IP/email — разные лимиты', () => {
    const svc = new RequestThrottleService();
    for (let i = 0; i < 5; i++) expect(svc.check('login:ip-a:a@x.io')).toBe(true);
    expect(svc.check('login:ip-a:a@x.io')).toBe(false);
    expect(svc.check('login:ip-b:b@x.io')).toBe(true); // другой ключ — не занят
  });

  function ctx(body: Record<string, unknown>, ip = '127.0.0.1'): ExecutionContext {
    const handler = function registerStub(): void {};
    const controller = class AuthControllerStub {};
    return {
      switchToHttp: () => ({ getRequest: () => ({ ip, body }) }),
      getHandler: () => handler,
      getClass: () => controller,
    } as unknown as ExecutionContext;
  }

  it('guard пропускает 5 и бросает 429 на 6-м; другие email не делят квоту', () => {
    const throttle = new RequestThrottleService();
    const guard = new ThrottleGuard(throttle);

    for (let i = 0; i < 5; i++) {
      expect(guard.canActivate(ctx({ email: 'a@x.io' }))).toBe(true);
    }
    expect(() => guard.canActivate(ctx({ email: 'a@x.io' }))).toThrow(HttpException);
    try {
      guard.canActivate(ctx({ email: 'a@x.io' }));
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(429);
    }
    // Другой email — свой счётчик.
    expect(guard.canActivate(ctx({ email: 'b@x.io' }))).toBe(true);
  });

  it('THROTTLE_DISABLED=true отключает проверку (для e2e)', () => {
    process.env.THROTTLE_DISABLED = 'true';
    const guard = new ThrottleGuard(new RequestThrottleService());
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(ctx({ email: 'a@x.io' }))).toBe(true);
    }
  });
});

// ── Шаблоны писем ──────────────────────────────────────────────────────

describe('templates', () => {
  it('resolveLang: en → en, ru/пусто → ru', () => {
    expect(resolveLang(undefined)).toBe('ru');
    expect(resolveLang('en-US,en;q=0.9')).toBe('en');
    expect(resolveLang('ru-RU,ru;q=0.9')).toBe('ru');
    expect(resolveLang('de-DE')).toBe('ru'); // неизвестный язык → русский
  });

  it('RU/EN шаблоны содержат ссылку активации', () => {
    const url = 'http://localhost:3000/activate/abc';
    expect(activationTemplate('ru', url).text).toContain(url);
    const en = activationTemplate('en', url);
    expect(en.subject).toContain('Confirm');
    expect(en.html).toContain(url);
  });
});

// ── Mailer console-режим (механизм для e2e) ────────────────────────────

describe('MailerService console transport', () => {
  let tmpDir: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'));
    for (const k of ['MAIL_TRANSPORT', 'MAIL_OUTBOX_DIR', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) {
      savedEnv[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('без SMTP-кредов письмо пишется JSON-файлом в outbox (его читает e2e)', async () => {
    process.env.MAIL_OUTBOX_DIR = tmpDir;
    const mailer = new MailerService();
    expect(mailer.currentMode).toBe('console');

    const res = await mailer.sendActivation(
      'user@test.local',
      'http://localhost:3000/activate/tok123',
      'en',
    );

    expect(res.mode).toBe('console');
    expect(res.file).toBeDefined();
    const record = JSON.parse(fs.readFileSync(res.file!, 'utf8')) as {
      to: string;
      subject: string;
      html: string;
    };
    expect(record.to).toBe('user@test.local');
    expect(record.html).toContain('http://localhost:3000/activate/tok123');

    // Строка в data/mail.log рядом с outbox.
    const mailLog = fs.readFileSync(path.join(tmpDir, '..', 'mail.log'), 'utf8');
    expect(mailLog).toContain('user@test.local');
  });

  it('MAIL_TRANSPORT=smtp без кредов → fallback console (письмо не теряется)', async () => {
    process.env.MAIL_OUTBOX_DIR = tmpDir;
    process.env.MAIL_TRANSPORT = 'smtp';
    const mailer = new MailerService();
    expect(mailer.currentMode).toBe('console');
    const res = await mailer.sendActivation('a@b.c', 'http://x/activate/t', 'ru');
    expect(res.mode).toBe('console');
  });
});