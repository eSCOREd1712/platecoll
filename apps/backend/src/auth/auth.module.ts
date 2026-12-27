import { Module } from '@nestjs/common';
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
    UsersModule,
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
  exports: [AuthService, JwtAuthGuard],
})
export class AuthModule {}
