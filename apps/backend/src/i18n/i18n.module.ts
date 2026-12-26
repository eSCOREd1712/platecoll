import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TranslationEntity } from './entities/translation.entity';

@Module({
  imports: [TypeOrmModule.forFeature([TranslationEntity])],
  exports: [TypeOrmModule],
})
export class I18nModule {}