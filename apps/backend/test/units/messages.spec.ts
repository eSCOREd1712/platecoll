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
import { IsNull } from 'typeorm';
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

function makeFeedback(o: {
  feedback?: AnyRepo;
  users?: AnyRepo;
  mailer?: { send: ReturnType<typeof vi.fn> };
  audit?: { log: ReturnType<typeof vi.fn> };
} = {}) {
  const feedback = o.feedback ?? mockRepo();
  const users = o.users ?? mockRepo();
  const mailer = o.mailer ?? { send: vi.fn(async () => ({ mode: 'console' })) };
  const audit = o.audit ?? { log: vi.fn(async () => undefined) };
  const svc = new FeedbackService(
    feedback,
    users,
    mailer as unknown as MailerService,
    audit as unknown as AuditService,
  );
  return { svc, feedback, users, mailer, audit };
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
    expect(users.findOne).toHaveBeenCalledWith({ where: { role: 'admin' }, order: { id: 'ASC' } });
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
    const save = vi.fn(async (x: unknown) => x);
    const auditLog = vi.fn(async () => undefined);
    const { svc } = makeFeedback({
      feedback: mockRepo({ findOne: vi.fn(async () => record), save }),
      audit: { log: auditLog },
    });

    const done = await svc.markDone(5, 9);
    expect(done.status).toBe('done');
    expect(save).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(9, 'update', 'feedback_message', 5, { status: 'done' });

    // Повторно — без новой мутации и аудита.
    await svc.markDone(5, 9);
    expect(save).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it('markDone: запись не найдена → 404', async () => {
    const { svc } = makeFeedback();
    await expect(svc.markDone(99, 9)).rejects.toThrow(NotFoundException);
  });
});

// ── Троттлер (задача 07 guard, лимиты задачи 08) ───────────────────────

class ThrottleStubs {
  @ThrottleLimit(10)
  sendMessage(): void {}

  submitFeedback(): void {}
}

function guardCtx(handlerName: 'sendMessage' | 'submitFeedback', req: Record<string, unknown>) {
  const handler = ThrottleStubs.prototype[handlerName];
  return {
    switchToHttp: () => ({ getRequest: () => req }),
    getHandler: () => handler,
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
      expect(guard.canActivate(guardCtx('sendMessage', req))).toBe(true);
    }
    try {
      guard.canActivate(guardCtx('sendMessage', req));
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
      expect(guard.canActivate(guardCtx('submitFeedback', req))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx('submitFeedback', req))).toThrow(HttpException);
  });

  it('разные пользователи (id из JWT) не делят квоту', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const reqA = { ip: '10.0.0.3', body: {}, user: { id: 1 } };
    for (let i = 0; i < 10; i++) {
      expect(guard.canActivate(guardCtx('sendMessage', reqA))).toBe(true);
    }
    expect(() => guard.canActivate(guardCtx('sendMessage', reqA))).toThrow(HttpException);

    const reqB = { ip: '10.0.0.3', body: {}, user: { id: 2 } };
    expect(guard.canActivate(guardCtx('sendMessage', reqB))).toBe(true);
  });

  it('THROTTLE_DISABLED=true отключает проверку (как в задаче 07)', () => {
    process.env.THROTTLE_DISABLED = 'true';
    const guard = new ThrottleGuard(new RequestThrottleService());
    const req = { ip: '10.0.0.4', body: {}, user: { id: 7 } };
    for (let i = 0; i < 15; i++) {
      expect(guard.canActivate(guardCtx('sendMessage', req))).toBe(true);
    }
  });
});