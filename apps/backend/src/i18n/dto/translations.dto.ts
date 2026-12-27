import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { TRANSLATABLE_ENTITIES, type TranslatableEntity } from '../translation.service';

/** GET /api/i18n/content — пакетное чтение переводов для фронта (задача 10 п.3). */
export class GetTranslationsQueryDto {
  /** Фильтр по сущности; без фильтра — все переводы языка. */
  @IsOptional()
  @IsIn(TRANSLATABLE_ENTITIES)
  entity?: string;

  /** Язык перевода; MVP — только en (ru — исходник, не хранится в translations). */
  @IsOptional()
  @IsIn(['en'])
  lang?: string;

  /** comma-separated id сущностей (≤500); необязателен. Парсится в контроллере. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  ids?: string;
}

/** PUT /api/i18n/content — ручная правка перевода админом (source=manual). */
export class UpsertTranslationDto {
  @IsIn(TRANSLATABLE_ENTITIES)
  entity: TranslatableEntity;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  entityId: number;

  /** Имя переводимого поля (name|title|description — см. хуки scheduleTranslate). */
  @IsString()
  @MaxLength(64)
  field: string;

  /** По умолчанию en (единственный язык MVP). */
  @IsOptional()
  @IsIn(['en'])
  lang?: string;

  @IsString()
  @Min(1)
  @MaxLength(2000)
  value: string;
}