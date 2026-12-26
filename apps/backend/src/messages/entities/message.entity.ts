import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Сообщение между пользователями (контекст — тип/экземпляр каталога).
 * from_user_id всегда берётся из JWT; чтение/создание — только участники
 * переписки (architecture-review п.9).
 */
@Entity('message')
@Index(['toUserId', 'readAt'])
export class MessageEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → user.id (отправитель, из JWT). */
  @Column({ type: 'integer' })
  fromUserId: number;

  /** FK → user.id (получатель). */
  @Column({ type: 'integer' })
  toUserId: number;

  @Column({ type: 'varchar', length: 2000 })
  body: string;

  /** FK → plate_type.id, nullable — контекст типа. */
  @Column({ type: 'integer', nullable: true })
  plateTypeId: number | null;

  /** FK → collection_instance.id, nullable — контекст экземпляра. */
  @Column({ type: 'integer', nullable: true })
  instanceId: number | null;

  /** Момент прочтения;null — не прочитано. */
  @Column({ type: 'datetime', nullable: true })
  readAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}