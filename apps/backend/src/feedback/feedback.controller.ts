import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ThrottleGuard } from '../auth/throttle';
import {
  CreateFeedbackDto,
  ListFeedbackQueryDto,
  UpdateFeedbackStatusDto,
} from './dto/feedback.dto';
import { FeedbackService } from './feedback.service';

interface UserRequest {
  user: { id: number };
}

/**
 * Обратная связь (задача 08, ТЗ §4):
 *   POST  /api/feedback         — авторизованный пользователь (JwtAuthGuard,
 *                                 троттлер 5/мин по умолчанию из задачи 07);
 *   GET   /api/feedback         — список обращений (admin: JwtAuthGuard+AdminGuard);
 *   PATCH /api/feedback/:id     — статус done (admin), мутация → audit_log.
 * Aliases /api/admin/feedback* — architecture §4 указывал admin-список на этом пути.
 */
@Controller(['feedback', 'admin/feedback'])
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post()
  @UseGuards(JwtAuthGuard, ThrottleGuard)
  create(@Body() dto: CreateFeedbackDto, @Request() req: UserRequest) {
    return this.feedback.create(req.user.id, dto.body);
  }

  @Get()
  @UseGuards(JwtAuthGuard, AdminGuard)
  list(@Query() query: ListFeedbackQueryDto) {
    return this.feedback.listAll(query);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, AdminGuard)
  markDone(
    @Param('id', ParseIntPipe) id: number,
    @Body() _dto: UpdateFeedbackStatusDto,
    @Request() req: UserRequest,
  ) {
    return this.feedback.markDone(id, req.user.id);
  }
}