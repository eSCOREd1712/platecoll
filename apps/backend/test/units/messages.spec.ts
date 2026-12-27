import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { DataSource, IsNull, Not } from 'typeorm';
import { MessagesService } from '../../src/messages/messages.service';
import {
  CreateMessageDto,
  ListMessagesQueryDto,
} from '../../src/messages/dto/message.dto';
import { FeedbackService } from '../../src/feedback/feedback.service';
import {
  CreateFeedbackDto,
  UpdateFeedbackStatusDto,
} from '../../src/feedback/dto/feedback.dto';
import {
  RequestThrottleService,
  ThrottleGuard,
  ThrottleLimit,
} from '../../src/auth/throttle';
import type { MailerService } from '../../src/mailer/mailer.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { MessageEntity } from '../../src/messages/entities/message.entity';

/**
 * Unit-тесты задач 08 (messages + feedback): права (from только из JWT,
 * чужая переписка → 403), лимиты тела (2000/4000) и троттлер
 * (10/мин сообщения, 5/мин фидбек). Моки репозиториев, без БД и сети —
 * стиль как в collections.spec.ts.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function mockRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    findOne: vi.fn(async () => null),
    findAndCount: vi.fn(async () => [[], 0]),
    count: vi.fn(async () => 0),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => ({ id: 1, ...(x as object) })),
    update: vi.fn(async (..._args: unknown[]) => ({ affected: 1 })),
    ...overrides,
  };
}

// ── DTO / валидация ────────────────────────────────────────────────────

describe('CreateMessageDto — поля и лимиты', () => {
  it('валидное тело проходит; from в DTO нет', () => {
    const dto = plainToInstance(CreateMessageDto, { toUserId: 2, body: 'привет' });
    expect(validateSync(dto)).toHaveLength(0);
    expect(Object.keys(dto)).not.toContain('from');
  });

  it('обязательны toUserId и body', () => {
    expect(validateSync(plainToInstance(CreateMessageDto, {})).length).toBeGreaterThan(0);
    expect(
      validateSync(plainToInstance(CreateMessageDto, { toUserId: 2 })).length,
    ).toBeGreaterThan(0);
  });

  it('тело > 2000 символов — ошибка валидации; ровно 2000 — ок', () => {
    const tooLong = plainToInstance(CreateMessageDto, {
      toUserId: 2,
      body: 'a'.repeat(2001),
    });
    expect(validateSync(tooLong).length).toBeGreaterThan(0);

    const exact = plainToInstance(CreateMessageDto, { toUserId: 2, body: 'a'.repeat(2000) });
    expect(validateSync(exact)).toHaveLength(0);
  });

  it('ValidationPipe (whitelist, как в main.ts) отбрасывает подсованный from', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const result = (await pipe.transform(
      { toUserId: '2', body: 'привет', from: 99 },
      { type: 'body', metatype: CreateMessageDto },
    )) as CreateMessageDto & Record<string, unknown>;
    expect(result).not.toHaveProperty('from');
    expect(result.toUserId).toBe(2); // строка → число через @Type
  });
});

describe('CreateFeedbackDto / UpdateFeedbackStatusDto', () => {
  it('тело ≤ 4000 проходит; > 4000 и пустое — ошибка', () => {
    expect(
      validateSync(plainToInstance(CreateFeedbackDto, { body: 'a'.repeat(4000) })),
    ).toHaveLength(0);
    expect(
      validateSync(plainToInstance(CreateFeedbackDto, { body: 'a'.repeat(4001) })).length,
    ).toBeGreaterThan(0);
    expect(validateSync(plainToInstance(CreateFeedbackDto, { body: '' })).length).toBeGreaterThan(0);
  });

  it('PATCH принимает только status=done', () => {
    expect(validateSync(plainToInstance(UpdateFeedbackStatusDto, { status: 'done' }))).toHaveLength(0);
    expect(
      validateSync(plainToInstance(UpdateFeedbackStatusDto, { status: 'new' })).length,
    ).toBeGreaterThan(0);
  });
});

// ── MessagesService ────────────────────────────────────────────────────

function makeMessages(o: { messages?: AnyRepo; users?: AnyRepo } = {}) {
  const messages = o.messages ?? mockRepo();
  const users = o.users ?? mockRepo();
  return { svc: new MessagesService(messages, users), messages, users };
}

const RECIPIENT = { id: 2, login: 'bob' };

describe('MessagesService.create', () => {
  it('from берётся только из JWT: лишний prop from в dto игнорируется', async () => {
    const { svc, messages, users } = makeMessages({
      users: mockRepo({ findOne: vi.fn(async () => RECIPIENT) }),
    });
    // «Взлом» через тело: dto с лишним from — сервис берёт отправителя из аргумента (JWT).
    const dto = { toUserId: 2, body: 'привет', from: 99 } as unknown as CreateMessageDto;
    const saved = await svc.create(1, dto);

    expect(users.findOne).toHaveBeenCalledWith({ where: { id: 2 } });
    const savedArg = messages.save.mock.calls[0][0] as Partial<MessageEntity>;
    expect(savedArg.fromUserId).toBe(1); // из JWT, не из dto.from
    expect(savedArg.readAt).toBeNull();
    expect(Object.keys(savedArg)).not.toContain('from');
    expect(saved).toBeTruthy();
  });

  it('сообщение самому себе → 400 (до походов в БД)', async () => {
    const { svc, users } = makeMessages();
    await expect(svc.create(1, { toUserId: 1, body: 'эй' })).rejects.toThrow(BadRequestException);
    expect(users.findOne).not.toHaveBeenCalled();
  });

  it('несуществующий получатель → 404', async () => {
    const { svc } = makeMessages({ users: mockRepo({ findOne: vi.fn(async () => null) }) });
    await expect(svc.create(1, { toUserId: 77, body: 'эй' })).rejects.toThrow(NotFoundException);
  });

  it('тело > 2000 — 400 на уровне сервиса (backstop)', async () => {
    const { svc } = makeMessages();
    await expect(
      svc.create(1, { toUserId: 2, body: 'a'.repeat(2001) }),
    ).rejects.toThrow(BadRequestException);
  });

  it('с контекстом plateTypeId/instanceId сохраняет как есть', async () => {
    const { svc, messages } = makeMessages({
      users: mockRepo({ findOne: vi.fn(async () => RECIPIENT) }),
    });
    await svc.create(1, { toUserId: 2, body: 'про тип', plateTypeId: 5, instanceId: 9 });
    expect(messages.save.mock.calls[0][0]).toMatchObject({
      plateTypeId: 5,
      instanceId: 9,
    });
  });
});

describe('MessagesService — списки и непрочитанные', () => {
  it('incoming/outgoing: пагинация limit/offset по умолчанию 20/0', async () => {
    const messages = mockRepo({
      findAndCount: vi.fn(async () => [[{ id: 3 }], 42]),
    });
    const { svc } = makeMessages({ messages });

    const incoming = await svc.listIncoming(1, {} as ListMessagesQueryDto);
    expect(incoming).toEqual({ items: [{ id: 3 }], total: 42 });
    expect(messages.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { toUserId: 1 }, take: 20, skip: 0 }),
    );

    await svc.listOutgoing(1, { limit: 5, offset: 10 });
    expect(messages.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { fromUserId: 1 }, take: 5, skip: 10 }),
    );
  });

  it('unread-count считает только входящие с readAt IS NULL', async () => {
    const count = vi.fn(async () => 4);
    const { svc } = makeMessages({ messages: mockRepo({ count }) });
    expect(await svc.unreadCount(1)).toEqual({ unread: 4 });
    expect(count).toHaveBeenCalledWith({ where: { toUserId: 1, readAt: IsNull() } });
  });
});

describe('MessagesService.getThread — права участников', () => {
  it('peer не найден → 404', async () => {
    const { svc } = makeMessages();
    await expect(svc.getThread(1, 77)).rejects.toThrow(NotFoundException);
  });

  it('чужая/пустая переписка (нет сообщений между парой) → 403', async () => {
    const { svc, messages, users } = makeMessages({
      users: mockRepo({ findOne: vi.fn(async () => RECIPIENT) }),
      messages: mockRepo({ findAndCount: vi.fn(async () => [[], 0]) }),
    });
    await expect(svc.getThread(1, 2)).rejects.toThrow(ForbiddenException);
    expect(messages.update).not.toHaveBeenCalled();
    expect(users.findOne).toHaveBeenCalled(); // 404-проверка раньше 403
  });

  it('участник читает переписку: входящие помечаются прочитанными', async () => {
    const old = new Date('2026-01-01T00:00:00Z');
    const inbound = { id: 1, fromUserId: 2, toUserId: 1, readAt: null };
    const outbound = { id: 2, fromUserId: 1, toUserId: 2, readAt: old };
    const update = vi.fn(async (..._args: unknown[]) => ({ affected: 1 }));
    const { svc } = makeMessages({
      users: mockRepo({ findOne: vi.fn(async () => RECIPIENT) }),
      messages: mockRepo({
        findAndCount: vi.fn(async () => [[inbound, outbound], 2]),
        update,
      }),
    });

    const thread = await svc.getThread(1, 2);
    expect(thread.total).toBe(2);
    // Ответ отражает прочтение без повторного SELECT.
    expect(thread.items[0].readAt).toBeInstanceOf(Date);
    expect(thread.items[1].readAt).toEqual(old);
    // В БД помечены только входящие этого пользователя от этого peer.
    expect(update).toHaveBeenCalledTimes(1);
    const [criteria, patch] = update.mock.calls[0] as [
      { toUserId?: number; fromUserId?: number; readAt?: unknown },
      { readAt?: Date },
    ];
    expect(criteria).toMatchObject({ toUserId: 1, fromUserId: 2 });
    expect(criteria.readAt).toBeDefined(); // IsNull()-критерий
    expect(patch.readAt).toBeInstanceOf(Date);
  });
});

// ── FeedbackService ────────────────────────────────────────────────────

/** Мок DataSource с transaction: запускает callback с manager; при ошибке
 *  callback-а эмулирует rollback (сохранённые сущности отбрасываются). */
function makeTxDataSource() {
  const savedEntities: unknown[] = [];
  const manager = {
    save: vi.fn(async (x: unknown) => {
      savedEntities.push(x);
      return x;
    }),
    update: vi.fn(async (..._args: unknown[]) => ({ affected: 1 })),
  };
  const dataSource = {
    transaction: vi.fn(async (fn: (m: typeof manager) => Promise<unknown>) => {
      try {
        return await fn(manager);
      } catch (e) {
        savedEntities.length = 0; // rollback: непрокоммиченные изменения отброшены
        throw e;
      }
    }),
  };
  return { dataSource, manager, savedEntities };
}

function makeFeedback(o: {
  feedback?: AnyRepo;
  users?: AnyRepo;
  mailer?: { send: ReturnType<typeof vi.fn> };
  audit?: { log: ReturnType<typeof vi.fn> };
  tx?: ReturnType<typeof makeTxDataSource>;
} = {}) {
  const feedback = o.feedback ?? mockRepo();
  const users = o.users ?? mockRepo();
  const mailer = o.mailer ?? { send: vi.fn(async () => ({ mode: 'console' })) };
  const audit = o.audit ?? { log: vi.fn(async () => undefined) };
  const tx = o.tx ?? makeTxDataSource();
  const svc = new FeedbackService(
    feedback,
    users,
    mailer as unknown as MailerService,
    tx.dataSource as unknown as DataSource,
    audit as unknown as AuditService,
  );
  return { svc, feedback, users, mailer, audit, tx };
}

describe('FeedbackService.create — БД + письмо админу', () => {
  beforeEach(() => {
    delete process.env.ADMIN_EMAIL;
    delete process.env.THROTTLE_DISABLED;
  });
  afterEach(() => {
    delete process.env.ADMIN_EMAIL;
    delete process.env.THROTTLE_DISABLED;
  });

  it('сохраняет запись и отправляет письмо первому admin-пользователю с email', async () => {
    const { svc, feedback, users, mailer } = makeFeedback({
      users: mockRepo({ findOne: vi.fn(async () => ({ id: 9, email: 'admin@platecoll.ru' })) }),
    });
    const saved = await svc.create(3, 'не работает витрина');

    expect(feedback.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 3, body: 'не работает витрина', status: 'new' }),
    );
    expect(users.findOne).toHaveBeenCalledWith({
      where: { role: 'admin', email: Not(IsNull()) },
      order: { id: 'ASC' },
    });
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'admin@platecoll.ru', text: 'не работает витрина' }),
    );
    expect(feedback.update).toHaveBeenCalledWith(1, { emailedAt: expect.any(Date) });
    expect(saved.emailedAt).toBeInstanceOf(Date);
  });

  it('ADMIN_EMAIL имеет приоритет над поиском admin-юзера', async () => {
    process.env.ADMIN_EMAIL = 'ops@example.org';
    const { svc, users, mailer } = makeFeedback();
    await svc.create(3, 'привет');
    expect(mailer.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@example.org' }));
    expect(users.findOne).not.toHaveBeenCalled();
  });

  it('получателя нет (env пуст + admin без email) — запись остаётся, письма нет', async () => {
    const { svc, feedback, mailer } = makeFeedback({
      users: mockRepo({ findOne: vi.fn(async () => ({ id: 9, email: null })) }),
    });
    const saved = await svc.create(3, 'тихий фидбек');
    expect(saved.id).toBe(1);
    expect(mailer.send).not.toHaveBeenCalled();
    expect(feedback.update).not.toHaveBeenCalled();
  });

  it('первый admin без email, второй с email — письмо уходит второму (фильтр email IS NOT NULL)', async () => {
    // Эмуляция БД: findOne с фильтром Not(IsNull()) не вернёт admin-а без email.
    const admins = [
      { id: 1, role: 'admin', email: null },
      { id: 2, role: 'admin', email: 'second@platecoll.ru' },
    ];
    const findOne = vi.fn(
      async (opts: { where: { role?: string; email?: unknown } }) =>
        admins.find((u) => u.role === opts.where.role && u.email != null) ?? null,
    );
    const { svc, users, mailer } = makeFeedback({ users: mockRepo({ findOne }) });
    await svc.create(3, 'фидбек');
    expect(findOne).toHaveBeenCalledWith({
      where: { role: 'admin', email: Not(IsNull()) },
      order: { id: 'ASC' },
    });
    expect(mailer.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'second@platecoll.ru' }),
    );
    expect(users.findOne).toHaveBeenCalledTimes(1);
  });

  it('сбой почты не откатывает запись (emailedAt остаётся null)', async () => {
    const { svc, feedback } = makeFeedback({
      mailer: { send: vi.fn(async () => { throw new Error('smtp down'); }) },
    });
    const saved = await svc.create(3, 'фидбек');
    expect(saved.id).toBe(1);
    expect(saved.emailedAt).toBeNull();
    expect(feedback.update).not.toHaveBeenCalled();
  });

  it('тело > 4000 → 400 (backstop сервиса)', async () => {
    const { svc } = makeFeedback();
    await expect(svc.create(3, 'a'.repeat(4001))).rejects.toThrow(BadRequestException);
  });
});

describe('FeedbackService — admin список и статус', () => {
  it('listAll: пагинация по умолчанию 20/0, новые первыми', async () => {
    const findAndCount = vi.fn(async () => [[{ id: 7 }], 1]);
    const { svc } = makeFeedback({ feedback: mockRepo({ findAndCount }) });
    expect(await svc.listAll({})).toEqual({ items: [{ id: 7 }], total: 1 });
    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ take: 20, skip: 0, order: { createdAt: 'DESC', id: 'DESC' } }),
    );
  });

  it('markDone: статус done + аудит; повторный вызов идемпотентен', async () => {
    const record = { id: 5, status: 'new', userId: 3, body: 'x' };
    const auditLog = vi.fn(async () => undefined);
    const tx = makeTxDataSource();
    const { svc } = makeFeedback({
      feedback: mockRepo({ findOne: vi.fn(async () => record) }),
      audit: { log: auditLog },
      tx,
    });

    const done = await svc.markDone(5, 9);
    expect(done.status).toBe('done');
    expect(tx.manager.save).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(9, 'update', 'feedback_message', 5, { status: 'done' });

    // Повторно — без новой мутации и аудита.
    await svc.markDone(5, 9);
    expect(tx.manager.save).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it('markDone: сбой аудита — статус НЕ сохранён (rollback), ошибка идёт наружу', async () => {
    const record = { id: 5, status: 'new', userId: 3, body: 'x' };
    const auditLog = vi.fn(async () => {
      throw new Error('audit down');
    });
    const tx = makeTxDataSource();
    const { svc } = makeFeedback({
      feedback: mockRepo({ findOne: vi.fn(async () => record) }),
      audit: { log: auditLog },
      tx,
    });

    await expect(svc.markDone(5, 9)).rejects.toThrow('audit down');
    // Транзакция откатана: статус не сохранён → повторный PATCH повторит аудит.
    expect(tx.savedEntities).toHaveLength(0);
  });

  it('markDone: запись не найдена → 404', async () => {
    const { svc } = makeFeedback();
    await expect(svc.markDone(99, 9)).rejects.toThrow(NotFoundException);
  });
});

// ── Троттлер (задача 07 guard, лимиты задачи 08) ───────────────────────

// Стабы контроллеров: у Messages и Feedback одинаковое имя метода create —
// счётчики троттлера должны быть раздельными (ключ содержит класс+метод).
class MessagesControllerStub {
  @ThrottleLimit(10)
  create(): void {}
}

class FeedbackControllerStub {
  create(): void {}
}

class AuthControllerStub {
  login(): void {}
}

function guardCtx(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controller: any,
  handlerName: string,
  req: Record<string, unknown>,
) {
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => controller.prototype[handlerName],
    getClass: () => controller,
  } as unknown as ExecutionContext;
}

describe('ThrottleGuard — лимиты messages 10/мин и feedback 5/мин', () => {
  afterEach(() => {
    delete process.env.THROTTLE_DISABLED;
  });

  it('@ThrottleLimit(10): 10 разрешены, 11-я — 429', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const req = { ip: '10.0.0.1', body: {}, user: { id: 7 } };
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toBe(true);
    }
    try {
      guard.canActivate(guardCtx(MessagesControllerStub, 'create', req));
      expect.unreachable('11-й запрос должен быть отклонён');
    } catch (e) {
      expect(e).toBeInstanceOf(HttpException);
      expect((e as HttpException).getStatus()).toBe(429);
    }
  });

  it('без декоратора действует лимит задачи 07 — 5/мин (feedback)', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const req = { ip: '10.0.0.2', body: {}, user: { id: 7 } };
    for (let i = 0; i < 5; i++) {
      expect(guard.canActivate(guardCtx(FeedbackControllerStub, 'create', req))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx(FeedbackControllerStub, 'create', req))).toThrow(HttpException);
  });

  it('разные пользователи (id из JWT) не делят квоту', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const reqA = { ip: '10.0.0.3', body: {}, user: { id: 1 } };
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', reqA))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx(MessagesControllerStub, 'create', reqA))).toThrow(HttpException);

    const reqB = { ip: '10.0.0.3', body: {}, user: { id: 2 } };
    expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', reqB))).toBe(true);
  });

  it('авторизованный запрос: ключ — только u:<id>; подмена email в теле не меняет ключ', () => {
    const check = vi.fn((_key: string, _limit: number) => true);
    const guard = new ThrottleGuard({ check } as unknown as RequestThrottleService);
    const base = { ip: '10.0.0.9', user: { id: 42 } };
    guard.canActivate(
      guardCtx(MessagesControllerStub, 'create', { ...base, body: { email: 'victim@example.org' } }),
    );
    guard.canActivate(
      guardCtx(MessagesControllerStub, 'create', {
        ...base,
        body: { email: 'attacker@example.org', login: 'x' },
      }),
    );

    const keys = check.mock.calls.map((call) => call[0]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toContain('u:42');
    expect(keys[0]).not.toContain('victim');
    expect(keys[1]).toBe(keys[0]); // подмена email не создаёт новый счётчик
  });

  it('обход лимита подменой email закрыт: 11-й запрос того же юзера — 429', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    for (let i = 0; i < 10; i++) {
      const req = { ip: '10.0.0.8', body: { email: `m${i}@evil.ru` }, user: { id: 5 } };
      expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toBe(true);
    }
    const req = { ip: '10.0.0.8', body: { email: 'fresh@evil.ru' }, user: { id: 5 } };
    expect(() => guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toThrow(HttpException);
  });

  it('публичный auth-маршрут (req.user нет): ключ — email из тела', () => {
    const check = vi.fn(() => true);
    const guard = new ThrottleGuard({ check } as unknown as RequestThrottleService);
    guard.canActivate(
      guardCtx(AuthControllerStub, 'login', { ip: '10.0.0.7', body: { email: 'Brute@Example.ORG' } }),
    );
    expect(check).toHaveBeenCalledWith(
      expect.stringContaining('brute@example.org'),
      expect.any(Number),
    );
  });

  it('разные контроллеры с методом create — независимые счётчики', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const req = { ip: '10.0.0.6', body: {}, user: { id: 7 } };
    // MessagesController.create — лимит 10 (декоратор).
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toThrow(HttpException);
    // FeedbackController.create — тот же IP/пользователь/имя метода, счётчик свой (5/мин).
    for (let i = 0; i < 5; i++) {
      expect(guard.canActivate(guardCtx(FeedbackControllerStub, 'create', req))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx(FeedbackControllerStub, 'create', req))).toThrow(HttpException);
  });

  it('THROTTLE_DISABLED=true отключает проверку (как в задаче 07)', () => {
    process.env.THROTTLE_DISABLED = 'true';
    const guard = new ThrottleGuard(new RequestThrottleService());
    const req = { ip: '10.0.0.4', body: {}, user: { id: 7 } };
    for (let i = 0; i < 15; i++) {
      expect(guard.canActivate(guardCtx(MessagesControllerStub, 'create', req))).toBe(true);
    }
  });
});