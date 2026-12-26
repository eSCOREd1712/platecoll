import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ImportSourceEntity } from './entities/import-source.entity';
import { ImportJobEntity } from './entities/import-job.entity';

@Module({
  imports: [TypeOrmModule.forFeature([ImportSourceEntity, ImportJobEntity])],
  exports: [TypeOrmModule],
})
export class ImportModule {}