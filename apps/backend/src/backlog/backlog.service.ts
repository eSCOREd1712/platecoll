import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { BACKLOG_TITLE_MAX_LENGTH } from './dto/backlog.dto';
import { TaskBacklogEntity } from './entities/task-backlog.entity';
import { renderBacklogMd } from './backlog-md';

/**
 * Бэклог задач админки: CRUD с записью в audit_log (как catalog-admin.service —
 * actorId передаётся из JWT контроллером). Список отдаётся «новые первыми»
 * (createdAt DESC, id DESC — tie-breaker при одинаковой точности дат).
 *
 * Автонумерация: при создании назначается num = MAX(num)+1 (уникальный индекс
 * в БД страхует от гонок) — номер «B-<num>» не переиспользуется после удаления.
 *
 * Файловая проекция: после каждой мутации перегенерируется backlog.md
 * (BACKLOG_MD_PATH или <корень репо>/backlog.md). Запись в файл best-effort —
 * БД источник истины, сбой файла не валит API (warn в лог). В test-окружении
 * синхронизация выключена (юнит-тесты не пишут в файловую систему репо).
 */
@Injectable()
export class BacklogService {
  constructor(
    @InjectRepository(TaskBacklogEntity)
    private readonly repo: Repository<TaskBacklogEntity>,
    private readonly audit: AuditService,
  ) {}

  /** POST /api/admin/backlog → новая запись status='open' + автономер + audit create. */
  async create(title: string, actorId: number): Promise<TaskBacklogEntity> {
    const trimmed = title.trim();
    // Backstop для обходов HTTP-валидации (дублирует @IsNotEmpty/@MaxLength в DTO).
    if (!trimmed) throw new BadRequestException('title не может быть пустым');
    if (trimmed.length > BACKLOG_TITLE_MAX_LENGTH) {
      throw new BadRequestException(
        `title не длиннее ${BACKLOG_TITLE_MAX_LENGTH} символов`,
      );
    }
    const num = await this.nextNum();
    const saved = await this.repo.save(this.repo.create({ title: trimmed, status: 'open', num }));
    await this.audit.log(actorId, 'create', 'task_backlog', saved.id, { title: saved.title, num });
    await this.syncFile();
    return saved;
  }

  /** GET /api/admin/backlog — все записи, новые первыми. */
  async list(): Promise<TaskBacklogEntity[]> {
    return this.repo.find({ order: { createdAt: 'DESC', id: 'DESC' } });
  }

  /** PATCH /api/admin/backlog/:id {status} — переключение open↔done + audit update. */
  async setStatus(id: number, status: 'done' | 'open', actorId: number): Promise<TaskBacklogEntity> {
    const record = await this.repo.findOne({ where: { id } });
    if (!record) throw new NotFoundException(`Задача бэклога #${id} не найдена`);
    record.status = status;
    const saved = await this.repo.save(record);
    await this.audit.log(actorId, 'update', 'task_backlog', id, { status });
    await this.syncFile();
    return saved;
  }

  /** DELETE /api/admin/backlog/:id + audit delete. */
  async remove(id: number, actorId: number): Promise<void> {
    const record = await this.repo.findOne({ where: { id } });
    if (!record) throw new NotFoundException(`Задача бэклога #${id} не найдена`);
    await this.repo.remove(record);
    await this.audit.log(actorId, 'delete', 'task_backlog', id, { title: record.title });
    await this.syncFile();
  }

  /** Следующий номер: MAX(num)+1 (после удалений номера не переиспользуются). */
  private async nextNum(): Promise<number> {
    const row = await this.repo
      .createQueryBuilder('b')
      .select('MAX(b.num)', 'max')
      .getRawOne();
    const max = row?.max != null ? Number(row.max) : 0;
    return max + 1;
  }

  /** Путь к backlog.md: env BACKLOG_MD_PATH или корень репо (cwd = apps/backend). */
  private backlogMdPath(): string {
    return (
      process.env.BACKLOG_MD_PATH ?? join(process.cwd(), '..', '..', 'backlog.md')
    );
  }

  /** Перегенерация backlog.md по текущему содержимому таблицы (best-effort). */
  private async syncFile(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      const items = await this.repo.find({ order: { num: 'ASC' } });
      await writeFile(this.backlogMdPath(), renderBacklogMd(items), 'utf8');
    } catch (err) {
      console.warn('[backlog] не удалось обновить backlog.md:', (err as Error).message);
    }
  }
}
