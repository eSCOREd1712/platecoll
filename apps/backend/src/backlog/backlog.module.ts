import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { BacklogController } from './backlog.controller';
import { BacklogService } from './backlog.service';
import { TaskBacklogEntity } from './entities/task-backlog.entity';

@Module({
  imports: [
    TypeOrmModule.forFeature([TaskBacklogEntity]),
    // JwtAuthGuard/AdminGuard (AdminGuard требует AuthModule-провайдеров),
    // AuditService для мутаций блога.
    AuthModule,
    AuditModule,
  ],
  controllers: [BacklogController],
  providers: [BacklogService],
})
export class BacklogModule {}