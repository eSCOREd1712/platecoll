import { Body, Controller, Get, Put, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { TranslationService } from './translation.service';
import { ContentFullService } from './content-full.service';
import { GetContentFullQueryDto, UpsertTranslationDto } from './dto/translations.dto';
import { AuditService } from '../audit/audit.service';

/**
 * Ручные правки переводов (задача 10 п.1): admin-only PUT /api/i18n/content.
 * Повторный автоперевод manual-строку НЕ перетирает (приоритет — в
 * TranslationService.saveAuto); повторная ручная правка перезаписывает предыдущую.
 */
@Controller('i18n')
@UseGuards(JwtAuthGuard, AdminGuard)
export class I18nAdminController {
  constructor(
    private readonly translations: TranslationService,
    private readonly audit: AuditService,
  ) {}

  /** Manual-правка пишет audit_log (фикс дуальной проверки 12): кто/что/над чем. */
  @Put('content')
  async putContent(
    @Body() dto: UpsertTranslationDto,
    @Request() req: { user: { id: number } },
  ) {
    const result = await this.translations.setManual(dto);
    // Для entity='ui' entityId не передаётся (фикс 0 внутри сервиса) — в аудит null.
    await this.audit.log(req.user.id, 'update', 'translation', dto.entityId ?? null, {
      entity: dto.entity,
      field: dto.field,
      lang: dto.lang,
    });
    return result;
  }
}

/**
 * Чтение предзаполнения вкладки «Контент справочников» /admin/i18n (задача A1):
 * admin-only GET /api/admin/i18n/content-full?entity=X — все записи сущности
 * с RU-исходником (колонка) и эффективным EN (перевод ?? базовый EN-источник).
 * Только чтение — правки идут через PUT /api/i18n/content (I18nAdminController).
 */
@Controller('admin/i18n')
@UseGuards(JwtAuthGuard, AdminGuard)
export class I18nAdminContentController {
  constructor(private readonly contentFull: ContentFullService) {}

  @Get('content-full')
  async getContentFull(@Query() query: GetContentFullQueryDto) {
    const items = await this.contentFull.getContentFull(query.entity);
    return { entity: query.entity, lang: query.lang || 'en', count: items.length, items };
  }
}