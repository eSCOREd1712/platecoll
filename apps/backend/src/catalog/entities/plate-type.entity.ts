import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Тип номера в каталоге (страна+период+категория+опции).
 *
 * Страна НЕ хранится колонкой country_id: она наследуется от Period
 * (architecture-review п.4 — дублирование forbidden, фильтрация через join).
 * rarity при создании/импорте = NULL (решение 2026-12-26): «не оценён»,
 * автопересчёт по владельцам заполняет позже; rarity_manual — ручной override.
 */
@Entity('plate_type')
@Check(`"form" IN ('rect', 'square', 'other')`)
@Check(`"rarity" BETWEEN 0 AND 10`)
export class PlateTypeEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → period.id (страна через период). */
  @Index()
  @Column({ type: 'integer' })
  periodId: number;

  /** FK → type_category.id. */
  @Index()
  @Column({ type: 'integer' })
  typeCategoryId: number;

  /** Форма пластины; nullable — если неизвестна. */
  @Column({ type: 'varchar', length: 16, nullable: true })
  form: 'rect' | 'square' | 'other' | null;

  /** Регион/район (в v2 — словарь);nullable. */
  @Column({ type: 'varchar', length: 128, nullable: true })
  region: string | null;

  /**
   * Английское имя региона (парная локаль region; решение 2026-12-28 —
   * EN-локаль каталога показывает EN-имена регионов). Двухуровневые значения
   * («Родитель / Ребёнок») хранят полную строку с префиксом; заполняется
   * скриптом scripts/group-native-regions.mjs из бэкапа псевдо-стран.
   */
  @Column({ type: 'varchar', length: 128, nullable: true })
  regionEn: string | null;

  /** Редкость 0–10;NULL = не оценён (импорт не ставит псевдозначения). */
  @Column({ type: 'integer', nullable: true })
  rarity: number | null;

  /** Редкость проставлена вручную админом (приоритетнее авто). */
  @Column({ type: 'boolean', default: false })
  rarityManual: boolean;

  /**
   * Расширяемые страновые атрибуты (keys snake_case, скалярные значения/массивы —
   * catalog-analytics §4.2). Хранится как jsonb (PG) / json-текст (SQLite,
   * simple-json сериализацией TypeORM).
   */
  @Column({ type: 'simple-json', nullable: true })
  attrsJsonb: Record<string, unknown> | null;

  /** file.id фото-эталога (S3), nullable. */
  @Column({ type: 'integer', nullable: true })
  referenceFileId: number | null;

  @Column({ type: 'varchar', length: 191, unique: true })
  slug: string;

  /** Ссылка на источник (URL+якорь) — для upsert при импорте. */
  @Column({ type: 'varchar', length: 512, nullable: true })
  sourceRef: string | null;

  /** Когда запись создана импортом;null — заведено вручную. */
  @Column({ nullable: true })
  importedAt: Date | null;

  /**
   * Поля, правленные вручную после импорта (защита ручных правок,
   * architecture-review п.8). text[] в PG, csv-текст в SQLite (simple-array).
   */
  @Column({ type: 'simple-array', nullable: true })
  editedFields: string[] | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}