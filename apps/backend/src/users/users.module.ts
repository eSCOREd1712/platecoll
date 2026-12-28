import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UserEntity } from './entities/user.entity';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../audit/audit.module';
import { I18nModule } from '../i18n/i18n.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([UserEntity]),
    // forwardRef: AuthModule ↔ UsersModule — цикл (задача 12: UsersController
    // шлёт активационное письмо через AuthService.issueAndSendActivation).
    forwardRef(() => AuthModule),
    // AuditService — аудит POST/PATCH/DELETE /users (фикс дуальной проверки 12).
    AuditModule,
    // TranslationService — автоперевод about в EN при сохранении профиля (28.12).
    I18nModule,
  ],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}