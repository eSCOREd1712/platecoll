import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  BadRequestException,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response, Request as ExpressRequest } from 'express';
import { AdminGuard } from '../auth/admin.guard';
import { Public } from '../auth/public.decorator';
import { FileService } from './file.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PresignedUploadRequestDto } from './dto/presigned-upload-request.dto';
import { PresignedDownloadQueryDto } from './dto/presigned-download-query.dto';
import { UpdateFileMetaRequestDto } from './dto/update-file-meta-request.dto';
import { ListFilesQueryDto } from './dto/list-files-query.dto';
import {
  isAllowedUploadMime,
  UPLOAD_MAX_FILE_SIZE_BYTES,
} from './file.utils';

/**
 * Контроллер файлов. Префикс `files` → итоговый путь `/api/files/...`.
 *
 * Все эндпоинты под JWT. fileKey передаётся в query (?fileKey=...) для
 * надёжной поддержки ключей со слэшами (напр. `uploads/abc_.png`).
 *
 * Эндпоинты:
 *   POST   /api/files                   multipart `file` → прямая загрузка
 *   POST   /api/files/presigned-upload  JSON   → presigned PUT url
 *   POST   /api/files/update-meta       JSON   → подтянуть size/contentType/inStorage
 *   GET    /api/files/presigned-url?fileKey=&disposition=&expiresIn=&filename=
 *   GET    /api/files/stream?fileKey=...       → стрим (inline)
 *   GET    /api/files/download?fileKey=...     → стрим (attachment)
 *   GET    /api/files/:id/meta                 → метаданные (владелец/admin, задача 12)
 *   DELETE /api/files?fileKey=...
 */
@Controller('files')
export class FilesController {
  constructor(private readonly fileService: FileService) {}

  /**
   * Прямая загрузка через multipart.
   * Задача 19 (M3/S1): лимит 10 МБ (multer → 400 через MulterLimitFilter) +
   * MIME-whitelist фото (jpeg/png/webp) → иначе 400.
   */
  @Post()
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: UPLOAD_MAX_FILE_SIZE_BYTES } }),
  )
  async uploadFile(@UploadedFile() file: Express.Multer.File, @Req() req: ExpressRequest) {
    if (!file) {
      throw new NotFoundException('No file uploaded (field "file" expected)');
    }
    if (!isAllowedUploadMime(file.mimetype)) {
      throw new BadRequestException(
        `Недопустимый формат файла (${file.mimetype || 'unknown'}); разрешены только JPEG/PNG/WEBP`,
      );
    }
    return this.fileService.uploadFileWithRandomName(file.buffer, {
      contentType: file.mimetype,
      originalFileName: file.originalname,
      userId: req.user?.['id'],
    });
  }

  /**
   * Метаданные по id (задача 12): для отрисовки аватара/фото экземпляра в ЛК
   * (fileId → fileKey → /files/stream). Только владелец записи или admin.
   */
  @Get(':id/meta')
  @UseGuards(JwtAuthGuard)
  getFileMeta(@Param('id', ParseIntPipe) id: number, @Req() req: ExpressRequest) {
    const user = req.user as { id?: number; role?: string } | undefined;
    return this.fileService.getMetaForOwner(id, {
      id: user?.id,
      role: user?.role,
    });
  }

  /** Список файлов с фильтром по fileKey и пагинацией. Аудит 28.12: перечисление
   * fileKey'ов всех юзеров — админ-операция (иначе обход privacy через stream). */
  @Get()
  @UseGuards(JwtAuthGuard, AdminGuard)
  async listFiles(@Query() query: ListFilesQueryDto) {
    return this.fileService.listFiles({
      search: query.search,
      limit: query.limit,
      offset: query.offset,
    });
  }

  /** Запрос presigned PUT-URL — клиент льёт файл напрямую в S3. */
  @Post('presigned-upload')
  @UseGuards(JwtAuthGuard)
  async presignedUpload(@Req() req: ExpressRequest, @Body() body: PresignedUploadRequestDto) {
    return this.fileService.getPresignedUploadUrl(
      { id: req.user?.['id'] },
      body,
    );
  }

  /**
   * Обновить мета после presigned-загрузки (size/contentType/inStorage=true).
   * Задача 19 (S9): только владелец файла или admin (caller → FileService).
   */
  @Post('update-meta')
  @UseGuards(JwtAuthGuard)
  async updateMeta(@Body() body: UpdateFileMetaRequestDto, @Req() req: ExpressRequest) {
    await this.fileService.updateFileMeta(body.fileKey, {
      id: Number(req.user?.['id']),
      role: req.user?.['role'],
    });
    return { ok: true };
  }

  /** Presigned GET-URL для скачивания. */
  @Get('presigned-url')
  @UseGuards(JwtAuthGuard)
  async presignedDownloadUrl(@Query() query: PresignedDownloadQueryDto, @Req() req: ExpressRequest) {
    if (!query.fileKey) throw new NotFoundException('fileKey is required');
    return this.fileService.getSignedDownloadUrl(query.fileKey, {
      disposition: query.disposition,
      filename: query.filename,
      expiresIn: query.expiresIn,
      caller: req.user as { id: number; role?: string },
    });
  }

  /** Стрим файла (inline — браузер показывает). */
  @Get('stream')
  @UseGuards(JwtAuthGuard)
  async streamFile(@Query('fileKey') fileKey: string, @Res() res: Response, @Req() req: ExpressRequest) {
    if (!fileKey) throw new NotFoundException('fileKey is required');
    await this.pipeFile(fileKey, res, 'inline', req.user as { id: number; role?: string });
  }

  /**
   * Публичный стрим фото БЕЗ JWT (задача 22, публичная витрина):
   * только фото экземпляров и эталоны типов — остальное 404 (см. FileService).
   */
  @Public()
  @Get('public-stream')
  async publicStreamFile(@Query('fileKey') fileKey: string, @Res() res: Response) {
    if (!fileKey) throw new NotFoundException('fileKey is required');
    if (!(await this.fileService.isPubliclyStreamable(fileKey))) {
      throw new NotFoundException('Файл не найден или не является публичным фото');
    }
    await this.pipeFile(fileKey, res, 'inline');
  }

  /** Скачивание файла (attachment — браузер сохраняет). */
  @Get('download')
  @UseGuards(JwtAuthGuard)
  async downloadFile(@Query('fileKey') fileKey: string, @Res() res: Response, @Req() req: ExpressRequest) {
    if (!fileKey) throw new NotFoundException('fileKey is required');
    await this.pipeFile(fileKey, res, 'attachment', req.user as { id: number; role?: string });
  }

  /**
   * Удаление файла (объект в S3 + запись в БД).
   * Задача 19 (M1): только admin или владелец файла (caller → FileService).
   */
  @Delete()
  @UseGuards(JwtAuthGuard)
  async deleteFile(@Query('fileKey') fileKey: string, @Req() req: ExpressRequest) {
    if (!fileKey) throw new NotFoundException('fileKey is required');
    return this.fileService.deleteFile(fileKey, {
      id: Number(req.user?.['id']),
      role: req.user?.['role'],
    });
  }

  // ───────────────────────── helpers ─────────────────────────

  private async pipeFile(
    fileKey: string,
    res: Response,
    disposition: 'inline' | 'attachment',
    caller?: { id: number; role?: string },
  ): Promise<void> {
    // Логика стрима — в FileService.streamToResponse (общая с публичным
    // эталоном /api/catalog/types/:slug/reference, задача 11 фикс).
    await this.fileService.streamToResponse(fileKey, res, disposition, caller);
  }
}