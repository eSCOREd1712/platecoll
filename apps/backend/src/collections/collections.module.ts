import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { RarityModule } from '../rarity/rarity.module';
import { FileEntity } from '../files/entities/file.entity';
import { CollectionInstanceEntity } from './entities/collection-instance.entity';
import { InstancePhotoEntity } from './entities/instance-photo.entity';
import { CollectionsService } from './collections.service';
import { CollectionsController, CollectionsInstancesController } from './collections.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([CollectionInstanceEntity, InstancePhotoEntity, FileEntity]),
    AuditModule,
    // Задача 09: триггеры автопересчёта редкости при мутациях экземпляров.
    RarityModule,
  ],
  controllers: [CollectionsController, CollectionsInstancesController],
  providers: [CollectionsService],
})
export class CollectionsModule {}