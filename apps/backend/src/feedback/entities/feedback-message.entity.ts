import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Обратная связь от пользователя (дублируется e-mail-уведомлением админу).
 */
@Entity('feedback_message')
@Index(['status'])
export class FeedbackMessageEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → user.id. */
  @Column({ type: 'integer' })
  userId: number;

  @Column({ type: 'varchar', length: 4000 })
  body: string;

  @Column({ type: 'varchar', length: 8, default: 'new' })
  status: 'new' | 'done';

  /** Когда отправлено e-mail-уведомление админу;null — ещё не отправлено. */
  @Column({ type: 'datetime', nullable: true })
  emailedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}