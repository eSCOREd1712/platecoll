import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { MailerModule } from '../mailer/mailer.module';
import { UserEntity } from '../users/entities/user.entity';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { FeedbackMessageEntity } from './entities/feedback-message.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([FeedbackMessageEntity, UserEntity]),
    // JwtAuthGuard/AdminGuard/ThrottleGuard (задача 07), MailerService (задача 07),
    // AuditService для PATCH status=done.
    AuthModule,
    MailerModule,
    AuditModule,
  ],
  controllers: [FeedbackController],
  providers: [FeedbackService],
})
export class FeedbackModule {}