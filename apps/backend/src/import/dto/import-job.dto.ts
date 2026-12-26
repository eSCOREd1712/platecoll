import { IsIn, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * POST /api/import/jobs (задача 04 п.2): запуск импорта.
 * ТЗ-спецификация использует snake_case `source_id`; принимаем и camelCase.
 */
export class CreateImportJobDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  source_id?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  sourceId?: number;

  /** Объём запуска: null/'all' — всё; иначе код континента (eu/am/...) или имя страницы. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  scope?: string;

  /** dry_run — отчёт без записи; apply — реальная запись (по умолчанию dry_run). */
  @IsOptional()
  @IsIn(['dry_run', 'apply'])
  mode?: 'dry_run' | 'apply';
}