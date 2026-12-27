import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { MailerService } from '../mailer/mailer.service';
import { UserEntity } from '../users/entities/user.entity';
import { FEEDBACK_BODY_MAX_LENGTH } from './dto/feedback.dto';
import { FeedbackMessageEntity } from './entities/feedback-message.entity';

/** Минимальное экранирование пользовательского текста в HTML письма админу. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Обратная связь (задача 08): запись в БД + дубль письмом админу через
 * MailerService (console-транспорт пишет письмо в data/outbox — см. задачу 07).
 * Получатель админа: env ADMIN_EMAIL, иначе первый admin-пользователь с email
 * (architecture §7.3 кредов не содержит; ADMIN_EMAIL — явный override).
 */
@Injectable()
export class FeedbackService {
  private readonly logger = new Logger(FeedbackService.name);

  constructor(
    @InjectRepository(FeedbackMessageEntity)
    private readonly feedback: Repository<FeedbackMessageEntity>,
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    private readonly mailer: MailerService,
    private readonly audit: AuditService,
  ) {}

  /** Создание обращения: БД-запись (status=new) + письмо админу (emailedAt). */
  async create(userId: number, body: string): Promise<FeedbackMessageEntity> {
    // Backstop для обходов HTTP-валидации (дублирует @MaxLength в DTO).
    if (body.length > FEEDBACK_BODY_MAX_LENGTH) {
      throw new BadRequestException(
        `Тело обращения не длиннее ${FEEDBACK_BODY_MAX_LENGTH} символов`,
      );
    }
    const saved = await this.feedback.save(
      this.feedback.create({ userId, body, status: 'new', emailedAt: null }),
    );
    await this.notifyAdmin(saved);
    return saved;
  }

  /** Письмо админу; сбой почты НЕ откатывает запись (emailedAt остаётся null). */
  private async notifyAdmin(record: FeedbackMessageEntity): Promise<void> {
    const to = await this.resolveAdminEmail();
    if (!to) {
      this.logger.warn(
        `Обратная связь #${record.id}: получатель не найден (ADMIN_EMAIL или admin с email) — письмо не отправлено`,
      );
      return;
    }
    try {
      await this.mailer.send({
        to,
        subject: `PlateColl: обратная связь от пользователя #${record.userId}`,
        text: record.body,
        html: `<p>${escapeHtml(record.body)}</p>`,
      });
      const emailedAt = new Date();
      await this.feedback.update(record.id, { emailedAt });
      record.emailedAt = emailedAt;
    } catch (e) {
      this.logger.error(
        `Обратная связь #${record.id}: не удалось отправить письмо админу (${to})`,
        e instanceof Error ? e.stack : String(e),
      );
    }
  }

  /** ADMIN_EMAIL имеет приоритет; иначе — первый admin-пользователь с email. */
  private async resolveAdminEmail(): Promise<string | null> {
    const fromEnv = (process.env.ADMIN_EMAIL || '').trim();
    if (fromEnv) return fromEnv;
    const admin = await this.users.findOne({
      where: { role: 'admin' },
      order: { id: 'ASC' },
    });
    return admin?.email ?? null;
  }

  /** GET /api/feedback (admin): список с пагинацией, новые первыми. */
  async listAll(query: {
    limit?: number;
    offset?: number;
  }): Promise<{ items: FeedbackMessageEntity[]; total: number }> {
    const [items, total] = await this.feedback.findAndCount({
      order: { createdAt: 'DESC', id: 'DESC' },
      take: query.limit ?? 20,
      skip: query.offset ?? 0,
    });
    return { items, total };
  }

  /** PATCH /api/feedback/:id {status:'done'} (admin) — идемпотентно, мутация в audit_log. */
  async markDone(id: number, actorId: number): Promise<FeedbackMessageEntity> {
    const record = await this.feedback.findOne({ where: { id } });
    if (!record) throw new NotFoundException(`Обратная связь #${id} не найдена`);
    if (record.status !== 'done') {
      record.status = 'done';
      await this.feedback.save(record);
      await this.audit.log(actorId, 'update', 'feedback_message', id, { status: 'done' });
    }
    return record;
  }
}