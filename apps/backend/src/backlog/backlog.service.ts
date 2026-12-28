import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { BACKLOG_TITLE_MAX_LENGTH } from './dto/backlog.dto';
import { TaskBacklogEntity } from './entities/task-backlog.entity';

/**
 * Бэклог задач админки: CRUD с записью в audit_log (как catalog-admin.service —
 * actorId передаётся из JWT контроллером). Список отдаётся «новые первыми»
 * (createdAt DESC, id DESC — tie-breaker при одинаковой точности дат).
 */
@Injectable()
export class BacklogService {
  constructor(
    @InjectRepository(TaskBacklogEntity)
    private readonly repo: Repository<TaskBacklogEntity>,
    private readonly audit: AuditService,
  ) {}

  /** POST /api/admin/backlog → новая запись status='open' + audit create. */
  async create(title: string, actorId: number): Promise<TaskBacklogEntity> {
    const trimmed = title.trim();
    // Backstop для обходов HTTP-валидации (дублирует @IsNotEmpty/@MaxLength в DTO).
    if (!trimmed) throw new BadRequestException('title не может быть пустым');
    if (trimmed.length > BACKLOG_TITLE_MAX_LENGTH) {
      throw new BadRequestException(
        `title не длиннее ${BACKLOG_TITLE_MAX_LENGTH} символов`,
      );
    }
    const saved = await this.repo.save(this.repo.create({ title: trimmed, status: 'open' }));
    await this.audit.log(actorId, 'create', 'task_backlog', saved.id, { title: saved.title });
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
    return saved;
  }

  /** DELETE /api/admin/backlog/:id + audit delete. */
  async remove(id: number, actorId: number): Promise<void> {
    const record = await this.repo.findOne({ where: { id } });
    if (!record) throw new NotFoundException(`Задача бэклога #${id} не найдена`);
    await this.repo.remove(record);
    await this.audit.log(actorId, 'delete', 'task_backlog', id, { title: record.title });
  }
}