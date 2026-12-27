import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ImportSourceEntity } from './entities/import-source.entity';
import { ImportJobEntity } from './entities/import-job.entity';
import { CountryEntity } from '../catalog/entities/country.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { FileEntity } from '../files/entities/file.entity';
import { FilesModule } from '../files/files.module';
import { AuditModule } from '../audit/audit.module';
import { I18nModule } from '../i18n/i18n.module';
import { ImportSourceService } from './import-source.service';
import { ImportJobService } from './import-job.service';
import { ImportApplyService } from './import-apply.service';
import { ImportRunnerService } from './import-runner.service';
import { ImportAdminController } from './import-admin.controller';

/**
 * Модуль импорта (задача 04): источники (admin-CRUD), джобы (claim/heartbeat/
 * восстановление), адаптеры источников, SSRF-защищённый fetch, apply-upsert
 * в каталог. Рантайм-воркер — единственный в слоте (ImportRunnerService).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ImportSourceEntity,
      ImportJobEntity,
      // Запись импорта пишет в сущности каталога и files (фото-эталоны).
      CountryEntity,
      PeriodEntity,
      TypeCategoryEntity,
      PlateTypeEntity,
      FileEntity,
    ]),
    FilesModule,
    AuditModule,
    // Автоперевод импортированных периодов/описаний типов (задача 10).
    I18nModule,
  ],
  controllers: [ImportAdminController],
  providers: [
    ImportSourceService,
    ImportJobService,
    ImportApplyService,
    ImportRunnerService,
  ],
  exports: [TypeOrmModule],
})
export class ImportModule {}