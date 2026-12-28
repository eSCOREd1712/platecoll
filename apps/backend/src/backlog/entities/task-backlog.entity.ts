import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Бэклог задач админки (пользовательские пожелания/идеи): title ≤2000,
 * статус open|done (CHECK в DDL миграции AddTaskBacklog; на уровне приложения
 * значения ограничивает UpdateBacklogStatusDto @IsIn — как у feedback status).
 *
 * num — автонумерация «B-<num>»: назначается сервисом при создании
 * (MAX(num)+1), уникальна и не переиспользуется после удаления — стабильный
 * человеческий идентификатор задачи для ссылок (чат, задачи, backlog.md).
 */
@Entity('task_backlog')
@Index(['status'])
export class TaskBacklogEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** Человекочитаемый стабильный номер задачи (B-<num>), MAX+1 при создании. */
  @Index('IDX_task_backlog_num', { unique: true })
  @Column({ type: 'integer', nullable: true })
  num: number;

  @Column({ type: 'varchar', length: 2000 })
  title: string;

  /** open — активная запись;done — выполнена (переключается PATCH-ом). */
  @Column({ type: 'varchar', length: 16, default: 'open' })
  status: 'open' | 'done';

  @CreateDateColumn()
  createdAt: Date;
}