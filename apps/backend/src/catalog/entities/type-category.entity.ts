import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Категория типа номера (гражданский/дипломатический/военный/полиция —
 * системные, is_system=true; админ может добавлять свои).
 */
@Entity('type_category')
export class TypeCategoryEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 128, unique: true })
  slug: string;

  @Column({ type: 'varchar', length: 256 })
  nameRu: string;

  @Column({ type: 'varchar', length: 256 })
  nameEn: string;

  /** Системная категория (seed); пользовательские — false. */
  @Column({ type: 'boolean', default: false })
  isSystem: boolean;
}