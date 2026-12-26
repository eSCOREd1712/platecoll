import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLogEntity } from './entities/audit-log.entity';

/**
 * Запись в audit_log (кто/что/над чем). Вызывается на каждую admin-мутацию
 * каталога (задача 03 п.4).
 */
@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(AuditLogEntity)
    private readonly repo: Repository<AuditLogEntity>,
  ) {}

  async log(
    actorId: number | null,
    action: string,
    entity: string,
    entityId: number | null,
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.repo.insert({
      actorId,
      action,
      entity,
      entityId,
      detailsJsonb: details ?? null,
    });
  }
}
