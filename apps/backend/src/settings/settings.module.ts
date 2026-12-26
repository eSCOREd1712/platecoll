import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppSettingEntity } from './entities/app-setting.entity';

@Module({
  imports: [TypeOrmModule.forFeature([AppSettingEntity])],
  exports: [TypeOrmModule],
})
export class SettingsModule {}