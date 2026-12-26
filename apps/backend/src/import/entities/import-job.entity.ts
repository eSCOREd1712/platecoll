import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Джоб импорта каталога из источника (dry_run — прогон без записи).
 * heartbeat_at — для детекта зависших running-джобов.
 */
@Entity('import_job')
@Index(['sourceId'])
@Index(['status'])
@Check(`"mode" IN ('dry_run', 'apply')`)
@Check(`"status" IN ('queued', 'running', 'done', 'failed')`)
export class ImportJobEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → import_source.id. */
  @Column({ type: 'integer' })
  sourceId: number;

  /** Параметры запуска (json), включая настройки адаптера. */
  @Column({ type: 'simple-json', nullable: true })
  paramsJsonb: Record<string, unknown> | null;

  @Column({ type: 'varchar', length: 8, default: 'dry_run' })
  mode: 'dry_run' | 'apply';

  @Column({ type: 'varchar', length: 8, default: 'queued' })
  status: 'queued' | 'running' | 'done' | 'failed';

  /** Статистика прогона (создано/пропущено/ошибки по сущностям). */
  @Column({ type: 'simple-json', nullable: true })
  statsJsonb: Record<string, unknown> | null;

  /** user.id — кто запустил джобу. */
  @Column({ type: 'integer' })
  createdBy: number;

  @CreateDateColumn()
  createdAt: Date;

  /** Завершение (успех или провал);null — ещё идёт. */
  @Column({ type: 'datetime', nullable: true })
  finishedAt: Date | null;

  /** Последний heartbeat воркера;для детекта зависших джобов. */
  @Column({ type: 'datetime', nullable: true })
  heartbeatAt: Date | null;
}