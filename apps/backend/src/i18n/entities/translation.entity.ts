import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Перевод поля сущности (авто-перевод + ручные правки админа).
 * Уникальность (entity, entityId, field, lang) — Upsert по этому ключу.
 */
@Entity('translation')
@Index('UQ_translation_entity_field_lang', ['entity', 'entityId', 'field', 'lang'], { unique: true })
export class TranslationEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** Имя сущности (country|plate_type|type_category|...). */
  @Column({ type: 'varchar', length: 64 })
  entity: string;

  @Column({ type: 'integer' })
  entityId: number;

  /** Имя переводимого поля; для entity='ui' — dotted-ключ UI-строки (≤100). */
  @Column({ type: 'varchar', length: 100 })
  field: string;

  /** Язык перевода (MVP: en). */
  @Column({ type: 'varchar', length: 8 })
  lang: string;

  @Column({ type: 'text' })
  value: string;

  /** auto — машинный перевод;manual — правка админа (приоритетнее). */
  @Column({ type: 'varchar', length: 8, default: 'auto' })
  source: 'auto' | 'manual';
}