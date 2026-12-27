import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';
import { RarityService } from './rarity.service';

/**
 * Автопересчёт редкости (задача 09). Импортируется CollectionsModule — триггеры
 * из CRUD экземпляров; отдельная регистрация в AppModule не требуется.
 */
@Module({
  imports: [TypeOrmModule.forFeature([PlateTypeEntity, CollectionInstanceEntity])],
  providers: [RarityService],
  exports: [RarityService],
})
export class RarityModule {}