import { Module } from '@nestjs/common';
import { MailerService } from './mailer.service';

/**
 * Модуль отправки писем (задача 07). Экспортирует MailerService —
 * его используют auth (активация) и далее feedback/messages.
 */
@Module({
  providers: [MailerService],
  exports: [MailerService],
})
export class MailerModule {}