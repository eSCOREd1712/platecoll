import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BacklogService } from './backlog.service';
import { CreateBacklogItemDto, UpdateBacklogStatusDto } from './dto/backlog.dto';

interface UserRequest {
  user: { id: number };
}

/**
 * Бэклог задач (админка): admin-only CRUD на /api/admin/backlog.
 *   GET    /api/admin/backlog        — список, новые первыми;
 *   POST   /api/admin/backlog {title} → 201;
 *   PATCH  /api/admin/backlog/:id {status:'done'|'open'} — переключение;
 *   DELETE /api/admin/backlog/:id.
 * Все мутации пишутся в audit_log (BacklogService).
 */
@Controller('admin/backlog')
@UseGuards(JwtAuthGuard, AdminGuard)
export class BacklogController {
  constructor(private readonly backlog: BacklogService) {}

  @Get()
  list() {
    return this.backlog.list();
  }

  @Post()
  create(@Body() dto: CreateBacklogItemDto, @Request() req: UserRequest) {
    return this.backlog.create(dto.title, req.user.id);
  }

  @Patch(':id')
  setStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBacklogStatusDto,
    @Request() req: UserRequest,
  ) {
    return this.backlog.setStatus(id, dto.status, req.user.id);
  }

  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number, @Request() req: UserRequest) {
    await this.backlog.remove(id, req.user.id);
  }
}