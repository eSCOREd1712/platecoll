import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Аудит действий админов/системы (кто, что, с какой сущностью сделал).
 */
@Entity('audit_log')
@Index(['entity', 'entityId'])
@Index(['actorId'])
export class AuditLogEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** user.id актора;nullable — системные действия. */
  @Column({ type: 'integer', nullable: true })
  actorId: number | null;

  /** Действие (создание/правка/удаление/импорт...). */
  @Column({ type: 'varchar', length: 64 })
  action: string;

  /** Имя затронутой сущности (plate_type, country...). */
  @Column({ type: 'varchar', length: 64 })
  entity: string;

  @Column({ type: 'integer', nullable: true })
  entityId: number | null;

  /** Детали (json): старые/новые значения и т.п. */
  @Column({ type: 'simple-json', nullable: true })
  detailsJsonb: Record<string, unknown> | null;

  @CreateDateColumn()
  createdAt: Date;
}