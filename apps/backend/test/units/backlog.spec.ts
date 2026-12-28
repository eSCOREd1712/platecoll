import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { BacklogService } from '../../src/backlog/backlog.service';
import {
  BACKLOG_TITLE_MAX_LENGTH,
  CreateBacklogItemDto,
  UpdateBacklogStatusDto,
} from '../../src/backlog/dto/backlog.dto';
import type { AuditService } from '../../src/audit/audit.service';

/**
 * Unit-тесты бэклога задач (админ-CRUD): валидация DTO (пустой title и
 * >2000 символов → ошибка валидации = HTTP 400; статус только done|open),
 * поведение сервиса на мок-репозитории и аудит мутаций. Стиль как в
 * messages.spec.ts — без БД и сети.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function mockRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    findOne: vi.fn(async () => null),
    find: vi.fn(async () => []),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => ({ id: 7, ...(x as object) })),
    remove: vi.fn(async () => undefined),
    // nextNum(): цепочка createQueryBuilder('b').select('MAX(b.num)','max').getRawOne()
    createQueryBuilder: vi.fn(() => {
      const qb: AnyRepo = { select: vi.fn(() => qb), getRawOne: vi.fn(async () => ({ max: '5' })) };
      return qb;
    }),
    ...overrides,
  };
}

function makeBacklog(o: { repo?: AnyRepo } = {}) {
  const repo = o.repo ?? mockRepo();
  const audit = { log: vi.fn(async () => undefined) };
  return {
    svc: new BacklogService(repo, audit as unknown as AuditService),
    repo,
    audit,
  };
}

// ── DTO / валидация ────────────────────────────────────────────────────

describe('CreateBacklogItemDto — поля и лимиты', () => {
  it('валидный title проходит', () => {
    expect(validateSync(plainToInstance(CreateBacklogItemDto, { title: 'идея' }))).toHaveLength(0);
  });

  it('пустой title — ошибка валидации', () => {
    expect(validateSync(plainToInstance(CreateBacklogItemDto, { title: '' })).length).toBeGreaterThan(0);
    expect(validateSync(plainToInstance(CreateBacklogItemDto, {})).length).toBeGreaterThan(0);
  });

  it('title > 2000 символов — ошибка; ровно 2000 — ок', () => {
    expect(
      validateSync(plainToInstance(CreateBacklogItemDto, { title: 'a'.repeat(BACKLOG_TITLE_MAX_LENGTH + 1) }))
        .length,
    ).toBeGreaterThan(0);
    expect(
      validateSync(plainToInstance(CreateBacklogItemDto, { title: 'a'.repeat(BACKLOG_TITLE_MAX_LENGTH) })),
    ).toHaveLength(0);
  });

  it('ValidationPipe (whitelist, как в main.ts): пустой title → BadRequest (400)', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    await expect(
      pipe.transform({ title: '' }, { type: 'body', metatype: CreateBacklogItemDto }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('UpdateBacklogStatusDto — переключатель статуса', () => {
  it('принимает только done|open', () => {
    expect(validateSync(plainToInstance(UpdateBacklogStatusDto, { status: 'done' }))).toHaveLength(0);
    expect(validateSync(plainToInstance(UpdateBacklogStatusDto, { status: 'open' }))).toHaveLength(0);
    expect(validateSync(plainToInstance(UpdateBacklogStatusDto, { status: 'new' })).length).toBeGreaterThan(0);
    expect(validateSync(plainToInstance(UpdateBacklogStatusDto, { status: 'bogus' })).length).toBeGreaterThan(0);
    expect(validateSync(plainToInstance(UpdateBacklogStatusDto, {})).length).toBeGreaterThan(0);
  });
});

// ── BacklogService ─────────────────────────────────────────────────────

describe('BacklogService.create', () => {
  it('сохраняет тримленный title со статусом open + audit create', async () => {
    const { svc, repo, audit } = makeBacklog();
    const saved = await svc.create('  идея задачи  ', 42);

    expect(repo.save.mock.calls[0][0]).toMatchObject({ title: 'идея задачи', status: 'open', num: 6 });
    expect(saved).toMatchObject({ id: 7, status: 'open' });
    expect(audit.log).toHaveBeenCalledWith(42, 'create', 'task_backlog', 7, { title: 'идея задачи', num: 6 });
  });

  it('только пробелы → 400 (backstop до походов в БД)', async () => {
    const { svc, repo } = makeBacklog();
    await expect(svc.create('   ', 1)).rejects.toThrow(BadRequestException);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('title > 2000 — 400 на уровне сервиса (backstop)', async () => {
    const { svc, repo } = makeBacklog();
    await expect(svc.create('a'.repeat(BACKLOG_TITLE_MAX_LENGTH + 1), 1)).rejects.toThrow(
      BadRequestException,
    );
    expect(repo.save).not.toHaveBeenCalled();
  });
});

describe('BacklogService.list', () => {
  it('запрашивает все записи «новые первыми» (createdAt DESC, id DESC)', async () => {
    const rows = [{ id: 2 }, { id: 1 }];
    const { svc, repo } = makeBacklog({ repo: mockRepo({ find: vi.fn(async () => rows) }) });
    expect(await svc.list()).toEqual(rows);
    expect(repo.find).toHaveBeenCalledWith({ order: { createdAt: 'DESC', id: 'DESC' } });
  });
});

describe('BacklogService.setStatus / remove', () => {
  it('несуществующая запись → 404', async () => {
    const { svc } = makeBacklog();
    await expect(svc.setStatus(99, 'done', 1)).rejects.toThrow(NotFoundException);
    await expect(svc.remove(99, 1)).rejects.toThrow(NotFoundException);
  });

  it('переключение open↔done: сохраняет статус + audit update', async () => {
    const record = { id: 5, title: 't', status: 'open' };
    const { svc, audit } = makeBacklog({
      repo: mockRepo({ findOne: vi.fn(async () => record) }),
    });

    const done = await svc.setStatus(5, 'done', 42);
    expect(record.status).toBe('done');
    expect(done.status).toBe('done');
    expect(audit.log).toHaveBeenCalledWith(42, 'update', 'task_backlog', 5, { status: 'done' });

    const open = await svc.setStatus(5, 'open', 42);
    expect(open.status).toBe('open');
    expect(audit.log).toHaveBeenLastCalledWith(42, 'update', 'task_backlog', 5, { status: 'open' });
  });

  it('remove удаляет запись + audit delete', async () => {
    const record = { id: 6, title: 't', status: 'open' };
    const { svc, repo, audit } = makeBacklog({
      repo: mockRepo({ findOne: vi.fn(async () => record) }),
    });

    await svc.remove(6, 42);
    expect(repo.remove).toHaveBeenCalledWith(record);
    expect(audit.log).toHaveBeenCalledWith(42, 'delete', 'task_backlog', 6, { title: 't' });
  });
});
// ── Автонумерация B-<num> ──────────────────────────────────────────────

describe('BacklogService.create — автонумерация', () => {
  it('назначает num = MAX(num)+1 из таблицы', async () => {
    const { svc, repo, audit } = makeBacklog();
    const saved = await svc.create('новая задача', 42);

    expect(saved).toMatchObject({ num: 6 }); // мок getRawOne → max '5'
    expect(audit.log).toHaveBeenCalledWith(
      42,
      'create',
      'task_backlog',
      7,
      { title: 'новая задача', num: 6 },
    );
    void repo;
  });

  it('пустая таблица → первый номер 1', async () => {
    const { svc } = makeBacklog({
      repo: mockRepo({
        createQueryBuilder: vi.fn(() => {
          const qb: AnyRepo = { select: vi.fn(() => qb), getRawOne: vi.fn(async () => ({ max: null })) };
          return qb;
        }),
      }),
    });
    const saved = await svc.create('первая', 1);
    expect(saved).toMatchObject({ num: 1 });
  });

  it('syncFile в test-окружении не пишет файл (BACKLOG_MD_PATH не создаётся)', async () => {
    const { svc } = makeBacklog();
    await svc.create('без файла', 1);
    expect(process.env.BACKLOG_MD_PATH).toBeUndefined();
  });
});
