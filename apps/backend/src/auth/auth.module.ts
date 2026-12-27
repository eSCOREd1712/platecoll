import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './jwt.strategy';
import { JwtAuthGuard } from './jwt-auth.guard';
import { EmailActivationEntity } from './email-activation.entity';
import { RequestThrottleService, ThrottleGuard } from './throttle';
import { MailerModule } from '../mailer/mailer.module';
import { UsersModule } from '../users/users.module';

@Module({
  imports: [
    // forwardRef: UsersModule тоже импортирует AuthModule (цикл) — задача 12
    // (активационное письмо при admin-создании юзера, UsersController).
    forwardRef(() => UsersModule),
    MailerModule,
    TypeOrmModule.forFeature([EmailActivationEntity]),
    PassportModule.register({}),
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'dev-secret-change-me',
      signOptions: { expiresIn: '24h' },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, JwtAuthGuard, RequestThrottleService, ThrottleGuard],
  // RequestThrottleService/ThrottleGuard экспортируются для переиспользования
  // на маршрутах задач 08 (messages/feedback) — общий in-memory счётчик.
  exports: [AuthService, JwtAuthGuard, RequestThrottleService, ThrottleGuard],
})
export class AuthModule {}
