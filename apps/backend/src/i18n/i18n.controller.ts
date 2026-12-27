import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Public } from '../auth/public.decorator';
import { CONTENT_IDS_LIMIT, TranslationService } from './translation.service';
import { GetTranslationsQueryDto } from './dto/translations.dto';

/**
 * Публичное чтение переводов контента (задача 10 п.3): SSR-страницы и фронт
 * берут карту «entity:entityId:field» → value одним запросом; отсутствие
 * перевода = отсутствие ключа (фронт падает на русский fallback).
 */
@Controller('i18n')
@Public()
export class I18nController {
  constructor(private readonly translations: TranslationService) {}

  @Get('content')
  async getContent(@Query() query: GetTranslationsQueryDto) {
    return this.translations.getContent(query.entity, query.lang || 'en', parseIds(query.ids));
  }
}

/** '1,2,3' → [1,2,3]; пустые сегменты отбрасываются; битое значение/limit → 400. */
function parseIds(raw?: string): number[] | undefined {
  if (!raw) return undefined;
  const parts = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (parts.length === 0) return undefined;
  const ids = parts.map(Number);
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
    throw new BadRequestException('ids: список положительных целых чисел через запятую');
  }
  if (ids.length > CONTENT_IDS_LIMIT) {
    throw new BadRequestException(`ids: не более ${CONTENT_IDS_LIMIT} элементов`);
  }
  return [...new Set(ids)];
}