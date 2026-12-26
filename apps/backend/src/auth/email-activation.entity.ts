import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Токен активации e-mail (расширение auth каркаса).
 * Один токен на пользователя; used_at фиксирует успешную активацию.
 */
@Entity('email_activation')
export class EmailActivationEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → user.id. */
  @Index()
  @Column({ type: 'integer' })
  userId: number;

  @Column({ type: 'varchar', length: 128, unique: true })
  token: string;

  @Column({ type: 'datetime' })
  expiresAt: Date;

  /** Момент использования;null — токен ещё не активирован. */
  @Column({ type: 'datetime', nullable: true })
  usedAt: Date | null;
}