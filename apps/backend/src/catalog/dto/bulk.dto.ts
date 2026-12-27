import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsOptional } from 'class-validator';
import { BULK_BATCH_LIMIT, type BulkRarityItemInput } from '../bulk.util';

/**
 * DTO bulk-операций над типами (задача 20).
 *
 * Элементы намеренно НЕ валидируются декораторами class-validator:
 * валидацию делает сервис (validateBulkRarityItems/validateBulkIds), чтобы
 * ошибка одного элемента давала 400 СПИСКОМ проблемных id (ТЗ п.3), а не
 * generic-ответ пайпа. Здесь — только структура батча и лимит 500.
 */
export class BulkRarityDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(BULK_BATCH_LIMIT, { message: `Лимит батча — ${BULK_BATCH_LIMIT} элементов` })
  items: BulkRarityItemInput[];

  /** По умолчанию true: rarity + rarity_manual=true; false — снять ручную метку. */
  @IsOptional()
  @IsBoolean()
  override?: boolean;
}

export class BulkIdsDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(BULK_BATCH_LIMIT, { message: `Лимит батча — ${BULK_BATCH_LIMIT} элементов` })
  ids: unknown[];
}