import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
} from 'typeorm';

@Entity('user')
export class UserEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  login: string;

  @Column()
  passwordHash: string;

  @Column({ type: 'varchar', default: 'user' })
  role: 'admin' | 'user';

  /** E-mail для активации/уведомлений;nullable — миграционное поле (каркас на login). */
  @Column({ type: 'varchar', length: 320, unique: true, nullable: true })
  email: string | null;

  /** E-mail подтверждён (после активации по токену из email_activation). */
  @Column({ type: 'boolean', default: false })
  emailVerified: boolean;

  /** file.id аватара (S3), nullable. */
  @Column({ type: 'integer', nullable: true })
  avatarFileId: number | null;

  /** О себе (публичный профиль). */
  @Column({ type: 'text', nullable: true })
  about: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
