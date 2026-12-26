import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * Членство страны в группе (M:N): составной PK (groupId, countryId).
 */
@Entity('country_group_member')
export class CountryGroupMemberEntity {
  /** FK → country_group.id. */
  @PrimaryColumn({ type: 'integer' })
  groupId: number;

  /** FK → country.id. */
  @PrimaryColumn({ type: 'integer' })
  countryId: number;
}