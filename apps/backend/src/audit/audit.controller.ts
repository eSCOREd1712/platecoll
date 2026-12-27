import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { AuditLogEntity } from './entities/audit-log.entity';
import { UserEntity } from '../users/entities/user.entity';

class ListAuditQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/**
 * Просмотр audit_log в админке (задача 12): кто/что/когда.
 * Только role='admin' (JwtAuthGuard + AdminGuard — стиль catalog-admin/import-admin).
 * Аудит append-only: только чтение, пагинация limit≤200, новые первыми.
 */
@Controller('audit')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AuditController {
  constructor(
    @InjectRepository(AuditLogEntity)
    private readonly audit: Repository<AuditLogEntity>,
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
  ) {}

  @Get()
  async list(@Query() query: ListAuditQueryDto) {
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const [rows, total] = await this.audit.findAndCount({
      order: { id: 'DESC' },
      take: limit,
      skip: offset,
    });
    // Логин актора одним IN-запросом (без N+1); системные записи actorId=null.
    const actorIds = [
      ...new Set(rows.map((r) => r.actorId).filter((x): x is number => x != null)),
    ];
    const actors = actorIds.length
      ? await this.users.find({ where: { id: In(actorIds) }, select: ['id', 'login'] })
      : [];
    const loginById = new Map(actors.map((u) => [u.id, u.login]));
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        actorId: r.actorId,
        actorLogin: r.actorId == null ? null : (loginById.get(r.actorId) ?? null),
        action: r.action,
        entity: r.entity,
        entityId: r.entityId,
        detailsJsonb: r.detailsJsonb,
        createdAt: r.createdAt,
      })),
    };
  }
}