import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * Query-параметры GET /api/catalog/types (ТЗ §5.1, архитектура §4).
 * Query-строки приходят строками → числа конвертит @Type + ValidationPipe(transform: true).
 */
export class TypeFilterQueryDto {
  /** slug или числовой id страны. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  country?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  period?: number;

  /** slug или числовой id категории. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  category?: string;

  @IsOptional()
  @IsIn(['rect', 'square', 'other'])
  form?: 'rect' | 'square' | 'other';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  region?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rarityMin?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rarityMax?: number;

  /** Текстовый поиск по slug/region. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}
