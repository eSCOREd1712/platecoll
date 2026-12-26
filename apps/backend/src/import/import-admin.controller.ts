import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { ImportSourceService } from './import-source.service';
import { ImportJobService } from './import-job.service';
import { CreateImportSourceDto, UpdateImportSourceDto } from './dto/import-source.dto';
import { CreateImportJobDto } from './dto/import-job.dto';
import type { ImportSourceEntity } from './entities/import-source.entity';
import type { ImportJobEntity } from './entities/import-job.entity';

class ListJobsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

interface AdminRequest {
  user: { id: number };
}

/**
 * Admin-API импорта (задача 04): источники (CRUD) + джобы (запуск/статусы).
 * Только role='admin' (JwtAuthGuard + AdminGuard, стиль catalog-admin).
 * Запуск джобы → 202 (явный код запуска, AC задачи 04); статусы — GET.
 */
@Controller('import')
@UseGuards(JwtAuthGuard, AdminGuard)
export class ImportAdminController {
  constructor(
    private readonly sources: ImportSourceService,
    private readonly jobs: ImportJobService,
  ) {}

  // ---- Источники ----

  @Get('sources')
  listSources(): Promise<ImportSourceEntity[]> {
    return this.sources.list();
  }

  @Get('sources/:id')
  getSource(@Param('id') id: string): Promise<ImportSourceEntity> {
    return this.sources.get(parseInt(id, 10));
  }

  @Post('sources')
  createSource(@Body() dto: CreateImportSourceDto, @Request() req: AdminRequest) {
    return this.sources.create(dto, req.user.id);
  }

  @Patch('sources/:id')
  updateSource(
    @Param('id') id: string,
    @Body() dto: UpdateImportSourceDto,
    @Request() req: AdminRequest,
  ) {
    return this.sources.update(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('sources/:id')
  deleteSource(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.sources.delete(parseInt(id, 10), req.user.id);
  }

  // ---- Джобы ----

  /** Запуск импорта: 202 Accepted (выполнение асинхронное воркером слота). */
  @Post('jobs')
  @HttpCode(202)
  createJob(@Body() dto: CreateImportJobDto, @Request() req: AdminRequest): Promise<ImportJobEntity> {
    return this.jobs.create(dto, req.user.id);
  }

  @Get('jobs')
  listJobs(@Query() query: ListJobsQueryDto): Promise<ImportJobEntity[]> {
    return this.jobs.list(query.limit ?? 50);
  }

  @Get('jobs/:id')
  getJob(@Param('id') id: string): Promise<ImportJobEntity> {
    return this.jobs.get(parseInt(id, 10));
  }
}