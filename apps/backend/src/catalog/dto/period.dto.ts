import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreatePeriodDto {
  /** FK → country.id (обязателен). */
  @Type(() => Number)
  @IsInt()
  countryId: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  fromYear?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  toYear?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleEn?: string;
}

export class UpdatePeriodDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  countryId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  fromYear?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  toYear?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleEn?: string;
}
