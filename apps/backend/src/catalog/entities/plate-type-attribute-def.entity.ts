import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Определение расширяемого атрибута (ключ attrsJsonb у PlateType):
 * подпись ru/en, тип значения, привязка к группе стран (пусто = глобален),
 * порядок отображения в UI/фильтрах (catalog-analytics §4.3).
 */
@Entity('plate_type_attribute_def')
export class PlateTypeAttributeDefEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** Ключ в attrsJsonb (snake_case), уникален. */
  @Column({ type: 'varchar', length: 128, unique: true })
  key: string;

  @Column({ type: 'varchar', length: 256 })
  nameRu: string;

  @Column({ type: 'varchar', length: 256 })
  nameEn: string;

  /** Тип значения: string|int|year|bool|enum. */
  @Column({ type: 'varchar', length: 16 })
  valueType: string;

  /** Допустимые значения для valueType='enum' (json-массив), иначе null. */
  @Column({ type: 'simple-json', nullable: true })
  enumValues: string[] | null;

  /** FK → country_group.id;null — атрибут глобален. */
  @Index()
  @Column({ type: 'integer', nullable: true })
  countryGroupId: number | null;

  /** Порядок отображения. */
  @Column({ type: 'integer', default: 0 })
  sort: number;
}