import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/** Статусы экземпляра (ТЗ §5.2); совпадает с CHECK в БД. */
export const INSTANCE_STATUSES = ['in_collection', 'want', 'for_exchange', 'for_sale'] as const;
export type InstanceStatus = (typeof INSTANCE_STATUSES)[number];

// Мутабельная копия для @IsIn (декоратор не принимает readonly-массив).
const STATUS_VALUES: string[] = [...INSTANCE_STATUSES];

export class CreateInstanceDto {
  @Type(() => Number)
  @IsInt()
  plateTypeId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  number: string;

  /** По умолчанию in_collection (default в entity). */
  @IsOptional()
  @IsIn(STATUS_VALUES)
  status?: InstanceStatus;

  /** Только при status='for_sale' (иначе 400); у for_sale обязательна и > 0. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  priceRub?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string | null;

  /**
   * file.id из POST /api/files; для in_collection/for_exchange/for_sale — 1–2 шт.
   * (валидирует сервис); для want — допустимо 0 (желание без фото).
   */
  @IsArray()
  @ArrayMaxSize(2)
  @IsInt({ each: true })
  @IsOptional()
  photoFileIds?: number[];
}

export class UpdateInstanceDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  number?: string;

  @IsOptional()
  @IsIn(STATUS_VALUES)
  status?: InstanceStatus;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  priceRub?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string | null;

  /** Замена фото: 1–2 шт.; без поля — существующие фото остаются. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @IsInt({ each: true })
  photoFileIds?: number[];
}