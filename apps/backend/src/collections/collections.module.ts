import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CollectionInstanceEntity } from './entities/collection-instance.entity';
import { InstancePhotoEntity } from './entities/instance-photo.entity';

@Module({
  imports: [TypeOrmModule.forFeature([CollectionInstanceEntity, InstancePhotoEntity])],
  exports: [TypeOrmModule],
})
export class CollectionsModule {}