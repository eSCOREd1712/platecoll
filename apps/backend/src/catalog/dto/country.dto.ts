import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateCountryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  /** ISO 3166-1 alpha-2. */
  @IsOptional()
  @IsString()
  @MaxLength(2)
  code?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  flagFileId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sort?: number;

  /** Континент-раздел каталога (af|am|as|eu|oc|general). */
  @IsOptional()
  @IsString()
  @MaxLength(16)
  continent?: string;

  @IsOptional()
  @IsIn(['current', 'former', 'territory'])
  status?: 'current' | 'former' | 'territory';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  parentCountryId?: number;

  /** Явный slug; иначе генерируется из названия (slugify). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}

export class UpdateCountryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2)
  code?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  flagFileId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sort?: number;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  continent?: string;

  @IsOptional()
  @IsIn(['current', 'former', 'territory'])
  status?: 'current' | 'former' | 'territory';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  parentCountryId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;
}
