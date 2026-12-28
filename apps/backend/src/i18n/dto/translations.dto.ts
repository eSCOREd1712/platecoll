import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { Type } from 'class-transformer';
import { TRANSLATABLE_ENTITIES, type TranslatableEntity } from '../translation.service';
import { CONTENT_ENTITIES, type ContentEntity } from '../content-full.service';

/** GET /api/i18n/content — пакетное чтение переводов для фронта (задача 10 п.3). */
export class GetTranslationsQueryDto {
  /** Фильтр по сущности; без фильтра — все переводы языка. */
  @IsOptional()
  @IsIn(TRANSLATABLE_ENTITIES)
  entity?: string;

  /** Язык перевода; en — перевод EN-локали, ru — RU-переводы контента с EN-исходником (напр. описания типов из WLP). */
  @IsOptional()
  @IsIn(['en', 'ru'])
  lang?: string;

  /** comma-separated id сущностей (≤500); необязателен. Парсится в контроллере. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  ids?: string;
}

/**
 * GET /api/admin/i18n/content-full — предзаполнение вкладки «Контент справочников»
 * /admin/i18n (задача A1): все записи сущности с RU-исходником и эффективным EN.
 */
export class GetContentFullQueryDto {
  /** Сущность справочника; 'ui' не входит (отдельная вкладка «Интерфейс»). */
  @IsIn(CONTENT_ENTITIES)
  entity: ContentEntity;

  /** Язык-акцент запроса (строка содержит обе колонки); по умолчанию en. */
  @IsOptional()
  @IsIn(['ru', 'en'])
  lang?: string;
}

/** PUT /api/i18n/content — ручная правка перевода админом (source=manual). */
export class UpsertTranslationDto {
  @IsIn(TRANSLATABLE_ENTITIES)
  entity: TranslatableEntity;

  /** Для entity='ui' не требуется — сервис фиксирует entityId=0 для переопределений. */
  @Type(() => Number)
  @ValidateIf((o) => o.entity !== 'ui')
  @IsInt()
  @Min(1)
  entityId: number;

  /**
   * Имя переводимого поля; допустимы только пары entity→field из белого списка
   * TRANSLATABLE_FIELDS (сервис отклоняет остальные — BadRequest → 400).
   * Для entity='ui' — dotted-ключ ≤100 симв. (паттерн проверяет сервис).
   */
  @IsString()
  @MaxLength(100)
  field: string;

  /** По умолчанию en; 'ru' — RU-переводы для контента с EN-исходником (задача 21/10, пилот массового перевода описаний). */
  @IsOptional()
  @IsIn(['en', 'ru'])
  lang?: string;

  // Минимальная длина строкой измеряется @MinLength, а не @Min (числовой
  // валидатор на строке всегда false → PUT manual давал 400; фикс дуальной проверки 10).
  // Для entity='ui' пустое значение разрешено — это «Сбросить» (удаление
  // переопределения); лимит 500 симв. и паттерн ключа проверяет сервис.
  @IsString()
  @MaxLength(2000)
  @ValidateIf((o) => o.entity !== 'ui')
  @MinLength(1)
  value: string;
}