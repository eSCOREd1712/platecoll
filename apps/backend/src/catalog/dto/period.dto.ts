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

/**
 * Правка периода. Nullable-поля (годы/названия) принимают явный null — очистка
 * значения: @IsOptional в class-validator пропускает null/undefined мимо всех
 * валидаторов свойства, @Type(() => Number) null не трогает (проверено).
 */
export class UpdatePeriodDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  countryId?: number;

  /** Год начала; null — очистить (колонка nullable). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  fromYear?: number | null;

  /** Год окончания; null — очистить (действующий период). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  toYear?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleRu?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleEn?: string | null;
}
