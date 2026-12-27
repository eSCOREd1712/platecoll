import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppSettingEntity } from '../settings/entities/app-setting.entity';
import { AuditModule } from '../audit/audit.module';
import { CbrService } from './cbr.service';
import { SettingsService } from './settings.service';
import { RatesService } from './rates.service';
import { RatesPublicController } from './rates-public.controller';
import { AdminSettingsController } from './admin-settings.controller';

/**
 * Витрина «продам» и курсы валют (задача 06): cbr.service (курс ЦБ + кэш 24ч),
 * settings.service (ручной курс и % админа в app_settings), rates.service
 * (эффективный курс + конвертация). Сущности listing НЕТ — статус for_sale
 * и priceRub живут на CollectionInstance (задача 02/05).
 */
@Module({
  imports: [TypeOrmModule.forFeature([AppSettingEntity]), AuditModule],
  controllers: [RatesPublicController, AdminSettingsController],
  providers: [CbrService, SettingsService, RatesService],
  exports: [RatesService],
})
export class ListingsModule {}