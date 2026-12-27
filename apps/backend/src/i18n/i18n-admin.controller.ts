import { Body, Controller, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { TranslationService } from './translation.service';
import { UpsertTranslationDto } from './dto/translations.dto';

/**
 * Ручные правки переводов (задача 10 п.1): admin-only PUT /api/i18n/content.
 * Повторный автоперевод manual-строку НЕ перетирает (приоритет — в
 * TranslationService.saveAuto); повторная ручная правка перезаписывает предыдущую.
 */
@Controller('i18n')
@UseGuards(JwtAuthGuard, AdminGuard)
export class I18nAdminController {
  constructor(private readonly translations: TranslationService) {}

  @Put('content')
  async putContent(@Body() dto: UpsertTranslationDto) {
    return this.translations.setManual(dto);
  }
}