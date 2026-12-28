import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Бэклог задач админки (пользовательские пожелания/идеи): title ≤2000,
 * статус open|done (CHECK в DDL миграции AddTaskBacklog; на уровне приложения
 * значения ограничивает UpdateBacklogStatusDto @IsIn — как у feedback status).
 */
@Entity('task_backlog')
@Index(['status'])
export class TaskBacklogEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 2000 })
  title: string;

  /** open — активная запись;done — выполнена (переключается PATCH-ом). */
  @Column({ type: 'varchar', length: 16, default: 'open' })
  status: 'open' | 'done';

  @CreateDateColumn()
  createdAt: Date;
}