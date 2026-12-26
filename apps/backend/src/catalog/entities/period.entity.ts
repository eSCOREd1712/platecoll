import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Период выпуска типов внутри страны (напр. «1932–1936»).
 * Страна типа номера наследуется ИМЕННО через период: у PlateType нет
 * country_id (architecture-review п.4) — фильтрация по стране идёт join'ом.
 */
@Entity('period')
@Index(['countryId'])
export class PeriodEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → country.id. */
  @Column({ type: 'integer' })
  countryId: number;

  /** Год начала; nullable — если годы не установлены даже вручную. */
  @Column({ type: 'integer', nullable: true })
  fromYear: number | null;

  /** Год окончания; nullable — действующий период. */
  @Column({ type: 'integer', nullable: true })
  toYear: number | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  titleRu: string | null;

  @Column({ type: 'varchar', length: 256, nullable: true })
  titleEn: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}