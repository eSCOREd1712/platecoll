import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Референс-источник для импорта каталога (управляемый админом список:
 * добавить/отключить; авто-отслеживание изменений источников не ведётся).
 */
@Entity('import_source')
export class ImportSourceEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 256 })
  name: string;

  @Column({ type: 'varchar', length: 512 })
  url: string;

  /** Имя адаптера парсинга (worldlicenseplates|francoplaque|avtonomer|fixture). */
  @Column({ type: 'varchar', length: 64 })
  adapter: string;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  /** Последняя проверка доступности источника;null — ещё не проверялся. */
  @Column({ nullable: true })
  lastCheckAt: Date | null;

  /** Последний успешный импорт из источника;null — ещё не импортировался. */
  @Column({ nullable: true })
  lastImportAt: Date | null;

  @Column({ type: 'text', nullable: true })
  notes: string | null;
}