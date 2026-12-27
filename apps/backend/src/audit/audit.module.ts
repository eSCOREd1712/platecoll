import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogEntity } from './entities/audit-log.entity';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { UserEntity } from '../users/entities/user.entity';

@Module({
  // UserEntity — для резолва actorLogin в GET /api/audit (задача 12).
  imports: [TypeOrmModule.forFeature([AuditLogEntity, UserEntity])],
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService, TypeOrmModule],
})
export class AuditModule {}