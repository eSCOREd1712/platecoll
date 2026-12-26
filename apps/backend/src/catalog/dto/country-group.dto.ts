import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCountryGroupDto {
  @IsString()
  @MaxLength(200)
  name: string;

  /** Явный slug; иначе генерируется из name (slugify). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}

export class UpdateCountryGroupDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}

/** POST /api/catalog/country-groups/:id/members. */
export class AddGroupMemberDto {
  @Type(() => Number)
  @IsInt()
  countryId: number;
}
