import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ThrottleGuard, ThrottleLimit } from '../auth/throttle';
import { CreateMessageDto, ListMessagesQueryDto } from './dto/message.dto';
import { MessagesService } from './messages.service';

interface UserRequest {
  user: { id: number };
}

/**
 * Внутренние сообщения (задача 08, ТЗ §4): все маршруты под JwtAuthGuard,
 * from берётся только из JWT. Отправка ограничена троттлером 10/мин
 * (ThrottleGuard задачи 07 + @ThrottleLimit).
 */
@Controller('messages')
@UseGuards(JwtAuthGuard)
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  @UseGuards(ThrottleGuard)
  @ThrottleLimit(10)
  create(@Body() dto: CreateMessageDto, @Request() req: UserRequest) {
    return this.messages.create(req.user.id, dto);
  }

  @Get('incoming')
  incoming(@Request() req: UserRequest, @Query() query: ListMessagesQueryDto) {
    return this.messages.listIncoming(req.user.id, query);
  }

  @Get('outgoing')
  outgoing(@Request() req: UserRequest, @Query() query: ListMessagesQueryDto) {
    return this.messages.listOutgoing(req.user.id, query);
  }

  @Get('unread-count')
  unreadCount(@Request() req: UserRequest) {
    return this.messages.unreadCount(req.user.id);
  }

  /** Переписка с пользователем :userId; чужая/пустая → 403, неизвестный → 404. */
  @Get('thread/:userId')
  thread(
    @Param('userId', ParseIntPipe) userId: number,
    @Request() req: UserRequest,
  ) {
    return this.messages.getThread(req.user.id, userId);
  }
}