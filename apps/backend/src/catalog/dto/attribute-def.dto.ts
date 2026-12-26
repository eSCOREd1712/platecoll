import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateAttributeDefDto {
  /** Ключ в attrsJsonb (snake_case), уникален. */
  @IsString()
  @MaxLength(128)
  key: string;

  @IsString()
  @MaxLength(200)
  nameRu: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  /** Тип значения: string|int|year|bool|enum. */
  @IsIn(['string', 'int', 'year', 'bool', 'enum'])
  valueType: string;

  /** Обязательно при valueType='enum'. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  enumValues?: string[];

  /** Привязка к группе стран; null — атрибут глобален. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  countryGroupId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sort?: number;
}

export class UpdateAttributeDefDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  key?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameRu?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  nameEn?: string;

  @IsOptional()
  @IsIn(['string', 'int', 'year', 'bool', 'enum'])
  valueType?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  enumValues?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  countryGroupId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sort?: number;
}
