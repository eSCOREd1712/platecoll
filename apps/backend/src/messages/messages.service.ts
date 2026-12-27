import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { UserEntity } from '../users/entities/user.entity';
import { CreateMessageDto, ListMessagesQueryDto, MESSAGE_BODY_MAX_LENGTH } from './dto/message.dto';
import { MessageEntity } from './entities/message.entity';

/**
 * Внутренние сообщения (задача 08). fromUserId всегда приходит из JWT —
 * сервис принимает его отдельным аргументом, подмена через тело запроса
 * невозможна (DTO поля `from` не содержит, whitelist-пайп отбрасывает лишнее).
 */
@Injectable()
export class MessagesService {
  constructor(
    @InjectRepository(MessageEntity)
    private readonly messages: Repository<MessageEntity>,
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
  ) {}

  /**
   * Отправка сообщения. Собственное сообщение → 400 (решение задачи 08:
   * запрещаем явно, а не «тихо принимаем»); получатель не найден → 404.
   * Контекст plateTypeId/instanceId — софт-ссылки без FK: наличие не проверяется
   * (архитектура §3 — объект контекста может быть удалён).
   */
  async create(fromUserId: number, dto: CreateMessageDto): Promise<MessageEntity> {
    if (dto.toUserId === fromUserId) {
      throw new BadRequestException('Нельзя отправить сообщение самому себе');
    }
    // Backstop для обходов HTTP-валидации (дублирует @MaxLength в DTO).
    if (dto.body.length > MESSAGE_BODY_MAX_LENGTH) {
      throw new BadRequestException(
        `Тело сообщения не длиннее ${MESSAGE_BODY_MAX_LENGTH} символов`,
      );
    }
    const recipient = await this.users.findOne({ where: { id: dto.toUserId } });
    if (!recipient) throw new NotFoundException(`Пользователь #${dto.toUserId} не найден`);

    const message = this.messages.create({
      fromUserId,
      toUserId: dto.toUserId,
      body: dto.body,
      plateTypeId: dto.plateTypeId ?? null,
      instanceId: dto.instanceId ?? null,
      readAt: null,
    });
    return this.messages.save(message);
  }

  /** GET /api/messages/incoming — входящие, новые первыми. */
  listIncoming(userId: number, query: ListMessagesQueryDto) {
    return this.list({ toUserId: userId }, query);
  }

  /** GET /api/messages/outgoing — отправленные, новые первыми. */
  listOutgoing(userId: number, query: ListMessagesQueryDto) {
    return this.list({ fromUserId: userId }, query);
  }

  private async list(
    where: Record<string, number>,
    query: ListMessagesQueryDto,
  ): Promise<{ items: MessageEntity[]; total: number }> {
    const [items, total] = await this.messages.findAndCount({
      where,
      order: { createdAt: 'DESC', id: 'DESC' },
      take: query.limit ?? 20,
      skip: query.offset ?? 0,
    });
    return { items, total };
  }

  /** GET /api/messages/unread-count — счётчик непрочитанных входящих. */
  async unreadCount(userId: number): Promise<{ unread: number }> {
    const unread = await this.messages.count({
      where: { toUserId: userId, readAt: IsNull() },
    });
    return { unread };
  }

  /**
   * GET /api/messages/thread/:userId — переписка с пользователем :userId
   * (оба направления), старые сначала. Только участники: если сообщений между
   * парой нет — 403 (чужая/несуществующая переписка); пользователь не найден — 404.
   * Входящие непрочитанные помечаются прочитанными (read_at = now).
   */
  async getThread(
    requesterId: number,
    peerId: number,
  ): Promise<{ items: MessageEntity[]; total: number }> {
    const peer = await this.users.findOne({ where: { id: peerId } });
    if (!peer) throw new NotFoundException(`Пользователь #${peerId} не найден`);

    const [items, total] = await this.messages.findAndCount({
      where: [
        { fromUserId: requesterId, toUserId: peerId },
        { fromUserId: peerId, toUserId: requesterId },
      ],
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (total === 0) {
      throw new ForbiddenException(
        'Переписка с этим пользователем пуста — вы её не участник',
      );
    }

    const now = new Date();
    await this.messages.update(
      { toUserId: requesterId, fromUserId: peerId, readAt: IsNull() },
      { readAt: now },
    );
    // Локально отражаем прочтение в ответе — без повторного SELECT.
    const patched = items.map((m) =>
      m.toUserId === requesterId && !m.readAt ? { ...m, readAt: now } : m,
    );
    return { items: patched, total };
  }
}