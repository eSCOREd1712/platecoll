import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Группа стран («СНГ», «ЕС», …) — реестр для членства (CountryGroupMember)
 * и привязки определений атрибутов (PlateTypeAttributeDef.countryGroupId).
 */
@Entity('country_group')
export class CountryGroupEntity {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'varchar', length: 128, unique: true })
  slug: string;

  @Column({ type: 'varchar', length: 256 })
  name: string;
}