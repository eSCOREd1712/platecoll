import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Фото экземпляра номера (1–2 на instance — лимит проверяется сервисом).
 */
@Entity('instance_photo')
@Index(['instanceId'])
export class InstancePhotoEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → collection_instance.id. */
  @Column({ type: 'integer' })
  instanceId: number;

  /** FK → file.id (S3). */
  @Column({ type: 'integer' })
  fileId: number;

  /** Порядок отображения фото. */
  @Column({ type: 'integer', default: 0 })
  sort: number;
}