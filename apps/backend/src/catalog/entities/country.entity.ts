import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Страна / территория каталога (архитектура §3, решения 2026-12-26).
 * Дочерние сущности (провинции, штаты, непризнанные территории) — отдельные
 * Country с parent_country_id; «бывшие» страны и территории помечаются status.
 */
@Entity('country')
export class CountryEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** Стабильный URL-идентификатор («russia», «usa-alabama»). */
  @Column({ type: 'varchar', length: 128, unique: true })
  slug: string;

  @Column({ type: 'varchar', length: 256, nullable: true })
  nameRu: string | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  nameEn: string | null;

  /** ISO 3166-1 alpha-2,nullable для исторических/непризнанных сущностей. */
  @Column({ type: 'varchar', length: 2, nullable: true })
  code: string | null;

  /** file.id флага (S3), nullable. */
  @Column({ type: 'integer', nullable: true })
  flagFileId: number | null;

  /** Порядок сортировки в списках каталога. */
  @Column({ type: 'integer', default: 0 })
  sort: number;

  /** Континент-раздел каталога (af|am|as|eu|oc|general), фильтруемая колонка. */
  @Index()
  @Column({ type: 'varchar', length: 16, nullable: true })
  continent: string | null;

  /** Типология источника WLP: текущая страна / бывшая страна / прочая территория. */
  @Column({ type: 'varchar', length: 16, default: 'current' })
  status: 'current' | 'former' | 'territory';

  /** Self-FK на родителя (дочерняя территория/штат/провинция), nullable. */
  @Index()
  @Column({ type: 'integer', nullable: true })
  parentCountryId: number | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}