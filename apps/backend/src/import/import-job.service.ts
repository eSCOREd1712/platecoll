import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { ImportJobEntity } from './entities/import-job.entity';
import { ImportSourceEntity } from './entities/import-source.entity';
import { CreateImportJobDto } from './dto/import-job.dto';

/** Порог «осиротевшести» running-джобы: heartbeat пишется каждые 10с (runner),
 * 90с — запас на несколько пропущенных пульсов. Живой воркер другого слота
 * (blue-green) со свежим heartbeat НЕ должен попадать под реочередуцию. */
const ORPHAN_AFTER_MS = 90_000;

/**
 * Джобы импорта (задача 04 п.2): создание (202), атомарный claim через БД,
 * heartbeat, восстановление осиротевших running при старте слота, статусы.
 *
 * Claim-протокол: SELECT кандидата (queued, oldest) → условный
 * `UPDATE ... WHERE id=:id AND status='queued'` → affected=1 означает,
 * что именно этот воркер Claim'нул джобу; affected=0 — конкурент уже взял,
 * повторяем со следующим кандидатом. Атомарность обеспечивает условный
 * UPDATE (работает и на SQLite, и на PG, без SELECT ... FOR UPDATE).
 */
@Injectable()
export class ImportJobService {
  private readonly logger = new Logger(ImportJobService.name);

  constructor(
    @InjectRepository(ImportJobEntity)
    private readonly jobs: Repository<ImportJobEntity>,
    @InjectRepository(ImportSourceEntity)
    private readonly sources: Repository<ImportSourceEntity>,
    private readonly audit: AuditService,
  ) {}

  /** POST /api/import/jobs — запуск (dry_run по умолчанию). */
  async create(dto: CreateImportJobDto, actorId: number): Promise<ImportJobEntity> {
    const sourceId = dto.source_id ?? dto.sourceId;
    if (!sourceId) throw new BadRequestException('source_id обязателен');
    const source = await this.sources.findOne({ where: { id: sourceId } });
    if (!source) throw new NotFoundException(`Источник #${sourceId} не найден`);
    if (!source.enabled) {
      throw new BadRequestException(`Источник "${source.name}" отключён — запуск невозможен`);
    }
    const job = await this.jobs.save(
      this.jobs.create({
        sourceId: source.id,
        mode: dto.mode ?? 'dry_run',
        status: 'queued',
        createdBy: actorId,
        paramsJsonb: { scope: dto.scope ?? null },
      }),
    );
    await this.audit.log(actorId, 'create', 'import_job', job.id, {
      sourceId: source.id,
      mode: job.mode,
      scope: dto.scope ?? null,
    });
    return job;
  }

  list(limit = 50): Promise<ImportJobEntity[]> {
    return this.jobs.find({ order: { id: 'DESC' }, take: limit });
  }

  async get(id: number): Promise<ImportJobEntity> {
    const job = await this.jobs.findOne({ where: { id } });
    if (!job) throw new NotFoundException(`Джоба #${id} не найдена`);
    return job;
  }

  /**
   * Атомарный claim следующей queued-джобы. null — очереди пусто или
   * всех кандидатов уже забрал конкурент.
   */
  async claimNext(): Promise<ImportJobEntity | null> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = await this.jobs.findOne({
        where: { status: 'queued' },
        order: { id: 'ASC' },
        select: ['id'],
      });
      if (!candidate) return null;
      const res = await this.jobs.update(
        { id: candidate.id, status: 'queued' },
        { status: 'running', heartbeatAt: new Date() },
      );
      if (res.affected) {
        return this.jobs.findOne({ where: { id: candidate.id } });
      }
      // Конкурент успел первым — пробуем следующего кандидата.
    }
    this.logger.warn('claimNext: все кандидаты забрашены конкурентом');
    return null;
  }

  /** Heartbeat воркера (детект зависших running-джоб). */
  async heartbeat(id: number): Promise<void> {
    await this.jobs.update(id, { heartbeatAt: new Date() });
  }

  /** Финализация: done/failed + stats + finishedAt. */
  async finish(
    id: number,
    status: 'done' | 'failed',
    stats: Record<string, unknown> | null,
  ): Promise<void> {
    await this.jobs.update(id, { status, statsJsonb: stats, finishedAt: new Date() });
  }

  /**
   * Восстановление при старте слота (задача 04 п.2): в queued возвращаются
   * только ОСИРОТЕВШие running-джобы — с протухшим heartbeat (старше 90с).
   * Running-джоба со свежим heartbeat принадлежит живому воркеру другого
   * слота (blue-green) и НЕ трогается — иначе двойное выполнение. claimNext
   * всегда ставит heartbeatAt, так что «вечных» running без heartbeat не
   * остаётся. queued-джобы подхватит poller. Возвращает число восстановленных.
   */
  async recoverOnStartup(): Promise<number> {
    const cutoff = new Date(Date.now() - ORPHAN_AFTER_MS);
    const res = await this.jobs.update(
      { status: 'running', heartbeatAt: LessThan(cutoff) },
      { status: 'queued' },
    );
    const count = res.affected ?? 0;
    if (count > 0) {
      this.logger.log(`Восстановлено ${count} джоб(ы) после рестарта слота`);
    }
    return count;
  }
}