import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreatePlateTypeDto {
  /** FK → period.id (страна наследуется от периода). */
  @Type(() => Number)
  @IsInt()
  periodId: number;

  /** FK → type_category.id. */
  @Type(() => Number)
  @IsInt()
  typeCategoryId: number;

  @IsOptional()
  @IsIn(['rect', 'square', 'other'])
  form?: 'rect' | 'square' | 'other';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  region?: string;

  /** Английское имя региона (парная локаль region; колонка entity). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  regionEn?: string;

  /** 0–10; при создании обычно NULL — ставит автопересчёт (задача 09). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rarity?: number;

  /** Расширяемые страновые атрибуты (ключи snake_case). */
  @IsOptional()
  @IsObject()
  attrsJsonb?: Record<string, unknown>;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  referenceFileId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  sourceRef?: string;

  /** Явный slug; иначе генерируется из страны/периода/категории. */
  @IsOptional()
  @IsString()
  @MaxLength(191)
  slug?: string;
}

export class UpdatePlateTypeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  periodId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  typeCategoryId?: number;

  @IsOptional()
  @IsIn(['rect', 'square', 'other'])
  form?: 'rect' | 'square' | 'other';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  region?: string;

  /** Английское имя региона (парная локаль region; колонка entity). */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  regionEn?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rarity?: number;

  @IsOptional()
  @IsObject()
  attrsJsonb?: Record<string, unknown>;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  referenceFileId?: number;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  sourceRef?: string;

  @IsOptional()
  @IsString()
  @MaxLength(191)
  slug?: string;
}

/** POST /api/catalog/types/:id/rarity — ручная редкость (rarity_manual=true). */
export class SetRarityDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  rarity: number;
}
