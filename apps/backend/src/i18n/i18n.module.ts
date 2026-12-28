import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TranslationEntity } from './entities/translation.entity';
import { CountryEntity } from '../catalog/entities/country.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { TranslationService } from './translation.service';
import { ContentFullService } from './content-full.service';
import {
  LibreTranslateProvider,
  TRANSLATION_PROVIDER,
} from './translation.provider';
import { I18nController } from './i18n.controller';
import { I18nAdminController, I18nAdminContentController } from './i18n-admin.controller';
import { AuditModule } from '../audit/audit.module';

/**
 * Модуль i18n-контента (задача 10): таблица translation (схема задачи 02,
 * миграция AddDomainSchema), фоновый автоперевод ru→en и ручные правки.
 * Экспортирует TranslationService — хуки создания записей стоят в
 * CatalogModule и ImportModule (импортируют этот модуль).
 *
 * Провайдер по умолчанию — LibreTranslate self-host (architecture §7.3/§10.1);
 * без LIBRETRANSLATE_URL провайдер disabled, автоперевод пропускается с логом.
 */
@Module({
  imports: [
    // Справочники (страны/периоды/типы/категории) — для content-full (задача A1):
    // RU-исходник берётся из их колонок, EN — translation ?? базовый EN-источник.
    TypeOrmModule.forFeature([
      TranslationEntity,
      CountryEntity,
      PeriodEntity,
      PlateTypeEntity,
      TypeCategoryEntity,
    ]),
    // AuditService — аудит ручных правок переводов (фикс дуальной проверки 12).
    AuditModule,
  ],
  controllers: [I18nController, I18nAdminController, I18nAdminContentController],
  providers: [
    TranslationService,
    ContentFullService,
    { provide: TRANSLATION_PROVIDER, useClass: LibreTranslateProvider },
  ],
  exports: [TranslationService],
})
export class I18nModule {}