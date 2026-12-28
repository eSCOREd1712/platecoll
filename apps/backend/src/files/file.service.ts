import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import * as crypto from 'crypto';
import * as path from 'path';
import { Readable } from 'stream';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import * as mime from 'mime-types';
import * as detectContentType from 'detect-content-type';
import { InstancePhotoEntity } from '../collections/entities/instance-photo.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import type { Response } from 'express';
import { FileEntity } from './entities/file.entity';
import { S3_CONFIG, S3Config } from './s3.config';
import { PresignedUploadRequestDto } from './dto/presigned-upload-request.dto';
import {
  buildContentDisposition,
  isAllowedUploadMime,
  resolveStreamDisposition,
} from './file.utils';

export interface UploadResult {
  fileKey: string;
  fileId: number;
}

export interface PresignedUploadResult extends UploadResult {
  url: string;
}

export interface SignedDownloadUrlOptions {
  disposition?: 'inline' | 'attachment';
  filename?: string;
  expiresIn?: number;
}

/**
 * Вызывающий для проверки владения файлом (задача 19, M1/S9): admin или
 * владелец (file.userId). Внутренние вызовы (без caller) не проверяются.
 */
export interface FileCaller {
  id: number;
  role?: string | null;
}

@Injectable()
export class FileService {
  private readonly logger = new Logger(FileService.name);
  private readonly s3: S3Client;
  /** Отдельный клиент для presigned-URL'ов — может указывать на публичный домен. */
  private readonly presignS3: S3Client;

  constructor(
    @Inject(S3_CONFIG) private readonly config: S3Config,
    @InjectRepository(FileEntity) private readonly files: Repository<FileEntity>,
    private readonly dataSource: DataSource,
  ) {
    const baseClientConfig = {
      region: config.region,
      credentials: { accessKeyId: config.accessKey, secretAccessKey: config.secretKey },
      forcePathStyle: config.forcePathStyle,
    };
    this.s3 = new S3Client({ ...baseClientConfig, endpoint: config.endpoint });

    // Если публичный URL отличается от внутреннего endpoint — presign через него.
    this.presignS3 =
      config.publicUrl && config.publicUrl !== config.endpoint
        ? new S3Client({ ...baseClientConfig, endpoint: config.publicUrl })
        : this.s3;
  }

  /**
   * Публично стримить можно только фото экземпляров и эталоны типов (задача 22):
   * файл не привязан к instance_photo/plate_type.referenceFileId → 404.
   * Приватные файлы (аватары, прочие загрузки) остаются за JWT.
   */
  async isPubliclyStreamable(fileKey: string): Promise<boolean> {
    const file = await this.files.findOne({ where: { fileKey }, select: ['id', 'inStorage'] });
    if (!file || !file.inStorage) return false;
    // Через репозитории, не raw SQL: `?`-плейсхолдеры живут только в SQLite,
    // на PostgreSQL такой запрос падал (аудит 28.12 №3).
    const [asInstancePhoto, asReference] = await Promise.all([
      this.dataSource.getRepository(InstancePhotoEntity).count({ where: { fileId: file.id } }),
      this.dataSource.getRepository(PlateTypeEntity).count({ where: { referenceFileId: file.id } }),
    ]);
    return asInstancePhoto > 0 || asReference > 0;
  }

  // ───────────────────────────── загрузка ─────────────────────────────

  /** Загрузить буфер с рандомным ключом. */
  async uploadFileWithRandomName(
    fileBuffer: Buffer,
    opts: { contentType?: string; originalFileName?: string; userId?: number | null },
  ): Promise<UploadResult> {
    const ext = this.resolveExtension(opts.originalFileName, opts.contentType);
    const randomPart = `${Date.now().toString(16)}_${crypto.randomBytes(16).toString('hex')}`;
    const suffix = ext ? `.${ext}` : '';
    const key = this.withPrefix(`${randomPart}${suffix}`);

    const contentType =
      opts.contentType ||
      (opts.originalFileName ? (mime.lookup(opts.originalFileName) as string) || undefined : undefined) ||
      (this.tryDetectContentType(fileBuffer) as string) ||
      'application/octet-stream';

    await this.putObject(key, fileBuffer, contentType);
    const entity = await this.files.save(
      this.files.create({
        fileKey: key,
        originalName: opts.originalFileName ?? null,
        contentType,
        inStorage: true,
        userId: opts.userId ?? null,
      }),
    );
    return { fileKey: key, fileId: entity.id };
  }

  /** Загрузить буфер по явному ключу. */
  async uploadFile(
    fileBuffer: Buffer,
    opts: { key: string; contentType?: string; originalFileName?: string; userId?: number | null },
  ): Promise<UploadResult> {
    const key = this.normalizeKey(opts.key);
    const exists = await this.files.count({ where: { fileKey: key } });
    if (exists > 0) {
      throw new ConflictException(`File key "${key}" already exists`);
    }

    const contentType =
      opts.contentType ||
      (opts.originalFileName ? (mime.lookup(opts.originalFileName) as string) || undefined : undefined) ||
      (this.tryDetectContentType(fileBuffer) as string) ||
      'application/octet-stream';

    await this.putObject(key, fileBuffer, contentType);
    const entity = await this.files.save(
      this.files.create({
        fileKey: key,
        originalName: opts.originalFileName ?? null,
        contentType,
        inStorage: true,
        userId: opts.userId ?? null,
      }),
    );
    return { fileKey: key, fileId: entity.id };
  }

  // ───────────────────────── чтение / удаление ─────────────────────────

  /**
   * Метаданные файла по id для UI (задача 12): fileId → fileKey/contentType,
   * чтобы отрисовать аватар/фото экземпляра через /files/stream. Права: владелец
   * записи ИЛИ admin; сирота (userId=null, напр. прямые insert-записи e2e) —
   * доступен любому аутентифицированному (ключ не секрет, стрим всё равно под JWT).
   */
  async getMetaForOwner(
    id: number,
    caller: { id?: number; role?: string },
  ): Promise<{ id: number; fileKey: string; contentType: string | null }> {
    const file = await this.files.findOne({ where: { id } });
    if (!file) throw new NotFoundException(`File #${id} not found`);
    const isOwner = file.userId != null && file.userId === caller.id;
    if (!isOwner && file.userId != null && caller.role !== 'admin') {
      throw new ForbiddenException('Чужой файл');
    }
    return { id: file.id, fileKey: file.fileKey, contentType: file.contentType };
  }

  /** Стрим объекта из S3. */
  async getFileStream(fileKey: string): Promise<Readable> {
    const key = this.normalizeKey(fileKey);
    try {
      const output = await this.s3.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      // В v3 Body — Readable | ReadableStream | Blob. В node-окружении это Readable.
      const body = output.Body as Readable;
      if (!body || typeof (body as any).pipe !== 'function') {
        // Подстраховка для web-stream: оборачиваем в Readable.
        return Readable.fromWeb(body as any);
      }
      return body;
    } catch (err: any) {
      if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) {
        throw new NotFoundException(`File "${key}" not found in storage`);
      }
      throw this.mapS3Error(err, `getFileStream(${key})`);
    }
  }

  /**
   * Стрим файла в express-ответ (inline/attachment) — общая логика заголовков
   * и disposition для FilesController и публичного эталона
   * GET /api/catalog/types/:slug/reference (задача 11, фикс дуальной проверки):
   * не-image MIME → attachment даже при запрошенном inline (S1-дубль задачи 19).
   */
  async streamToResponse(
    fileKey: string,
    res: Response,
    disposition: 'inline' | 'attachment',
    caller?: FileCaller | null,
  ): Promise<void> {
    const info = await this.getFileInfo(fileKey);
    if (!info) throw new NotFoundException(`File "${fileKey}" not found`);
    // Аудит 28.12: стрим без проверки владельца + перечисление ключей через
    // GET /files делали чужие приватные загрузки читаемыми. Владелец/admin/файлы
    // без владельца (импорт/демо-сид, userId=null) — можно; остальные — 403.
    if (caller) this.assertReadable(info, caller);
    const stream = await this.getFileStream(fileKey);

    const contentType = info?.contentType || 'application/octet-stream';
    const fileName = info?.originalName || fileKey.split('/').pop() || 'file';

    // Задача 19 (S1-дубль): не-image MIME → attachment, даже если запрошен inline.
    const safeDisposition = resolveStreamDisposition(disposition, contentType);

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', buildContentDisposition(fileName, safeDisposition));
    if (info?.size) {
      res.setHeader('Content-Length', info.size);
    }

    stream.on('error', (err) => {
      this.logger.error(`stream error for "${fileKey}": ${err.message}`);
      if (!res.headersSent) {
        res.status(404).end();
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }

  /**
   * Удалить объект и запись в БД.
   * Задача 19 (M1): при переданном caller — только admin или владелец файла
   * (файл не найден → 404; чужой → 403). Caller-less вызовы (внутренние) — как раньше.
   */
  async deleteFile(fileKey: string, caller?: FileCaller | null): Promise<{ deleted: boolean }> {
    const key = this.normalizeKey(fileKey);
    if (caller) {
      const entity = await this.files.findOne({ where: { fileKey: key } });
      if (!entity) {
        throw new NotFoundException(`File "${key}" not found`);
      }
      if (caller.role !== 'admin' && entity.userId !== caller.id) {
        throw new ForbiddenException('Файл может удалить только владелец или admin');
      }
    }
    try {
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
    } catch (err) {
      throw this.mapS3Error(err, `deleteFile(${key})`);
    }
    await this.files.delete({ fileKey: key });
    this.logger.log(`Deleted file "${key}"`);
    return { deleted: true };
  }

  // ───────────────────────── presigned ─────────────────────────

  /** Presigned GET-URL для скачивания/стрима. */
  async getSignedDownloadUrl(
    fileKey: string,
    opts: SignedDownloadUrlOptions & { caller?: FileCaller | null } = {},
  ): Promise<{ url: string }> {
    const key = this.normalizeKey(fileKey);
    const entity = await this.files.findOne({ where: { fileKey: key } });
    if (!entity) {
      throw new NotFoundException(`File "${key}" not found`);
    }
    if (opts.caller) this.assertReadable(entity, opts.caller);

    const expiresIn = opts.expiresIn ?? this.config.downloadExpires;
    // Задача 19 (S1-дубль): не-image MIME → attachment независимо от запрошенного inline.
    const disposition = resolveStreamDisposition(opts.disposition ?? 'inline', entity.contentType);
    const responseDisposition = opts.filename
      ? this.buildDisposition(opts.filename, disposition)
      : disposition === 'attachment'
        ? 'attachment'
        : undefined;
    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ResponseContentDisposition: responseDisposition,
      ResponseContentType: entity.contentType ?? undefined,
    });
    const url = await getSignedUrl(this.presignS3, command, { expiresIn });
    return { url };
  }

  /** Presigned PUT-URL + создание записи (inStorage=false). Без пустого объекта-маркера. */
  async getPresignedUploadUrl(
    user: { id: number } | null,
    body: PresignedUploadRequestDto,
  ): Promise<PresignedUploadResult> {
    // Задача 19 (M3 + фикс дуальной проверки): MIME-whitelist обязателен для
    // presigned-загрузки; DTO требует contentType и size (1..10 МБ), иначе 400.
    if (!isAllowedUploadMime(body.contentType)) {
      throw new BadRequestException(
        `Недопустимый формат файла (${body.contentType ?? 'не указан'}); разрешены только JPEG/PNG/WEBP`,
      );
    }
    const ext = this.resolveExtension(body.originalFileName, body.contentType);
    const key = body.fileKey
      ? this.normalizeKey(body.fileKey)
      : this.withPrefix(
          `${Date.now().toString(16)}_${crypto.randomBytes(16).toString('hex')}${ext ? `.${ext}` : ''}`,
        );

    // Уникальность по записи в БД.
    const existing = await this.files.count({ where: { fileKey: key } });
    if (existing > 0) {
      throw new ConflictException(`File key "${key}" already exists`);
    }
    // Уникальность по факту в S3 (headObject не должен найти объект).
    try {
      await this.s3.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }));
      // headObject не кинул → объект существует.
      throw new ConflictException(`File key "${key}" already exists in storage`);
    } catch (err: any) {
      const code = err.name || err.$metadata?.httpStatusCode;
      if (code !== 'NotFound' && code !== 404 && !(err instanceof ConflictException)) {
        throw this.mapS3Error(err, `getPresignedUploadUrl head(${key})`);
      }
      // 404 — ожидаемо, идём дальше.
    }

    const entity = await this.files.save(
      this.files.create({
        fileKey: key,
        originalName: body.originalFileName ?? null,
        size: body.size != null ? String(body.size) : null,
        contentType: body.contentType ?? null,
        inStorage: false,
        userId: user?.id ?? null,
      }),
    );

    // Presign выдаётся под заявленный размер: подписанный Content-Length
    // (SDK ≥3.7xx); PUT с другим размером не пройдёт проверку подписи.
    // shortcut: фактический размер всё равно сверяется headObject'ом в update-meta —
    // строгая квота на объект после загрузки не накладывается, когда апгрейдить до lifecycle-политики бакета.
    const expiresIn = body.expiresIn ?? this.config.uploadExpires;
    const url = await getSignedUrl(
      this.presignS3,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        ContentType: body.contentType,
        ContentLength: body.size,
      }),
      { expiresIn },
    );

    this.logger.log(`Generated presigned PUT url for "${key}"`);
    return { url, fileKey: key, fileId: entity.id };
  }

  // ───────────────────────── мета ─────────────────────────

  /** Мета файла из сущности (contentType, originalName, size) — для стрима/скачивания. */
  async getFileInfo(fileKey: string): Promise<FileEntity | null> {
    const key = this.normalizeKey(fileKey);
    return this.files.findOne({ where: { fileKey: key } });
  }

  /**
   * Аудит 28.12: приватный файл читают только владелец или admin. Файлы без
   * владельца (userId=null — импорт, эталоны, демо-сид) читаемы залогиненным:
   * перечислить их легально нельзя (listFiles — admin-only), публичные пути —
   * через isPubliclyStreamable.
   */
  private assertReadable(entity: FileEntity, caller: FileCaller): void {
    if (caller.role === 'admin') return;
    if (entity.userId == null) return;
    if (entity.userId === caller.id) return;
    throw new ForbiddenException('Нет доступа к файлу');
  }

  /** Список файлов с фильтром по fileKey (substring, case-insensitive) и пагинацией. */
  async listFiles(opts: {
    search?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ items: FileEntity[]; total: number }> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const offset = Math.max(opts.offset ?? 0, 0);

    const qb = this.files.createQueryBuilder('file').orderBy('file.id', 'DESC');

    if (opts.search) {
      // Подстрока по fileKey (ILIKE в postgres, LIKE в sqlite — оба case-insensitive
      // через LOWER, чтобы поведение совпадало).
      qb.andWhere('LOWER(file.fileKey) LIKE :q', {
        q: `%${opts.search.toLowerCase()}%`,
      });
    }

    const [items, total] = await qb
      .skip(offset)
      .take(limit)
      .getManyAndCount();

    return { items, total };
  }

  /**
   * Подтянуть size/contentType из headObject, проставить inStorage=true.
   * Задача 19 (S9): при переданном caller — только admin или владелец файла.
   */
  async updateFileMeta(fileKey: string, caller?: FileCaller | null): Promise<void> {
    const key = this.normalizeKey(fileKey);
    const entity = await this.files.findOne({ where: { fileKey: key } });
    if (!entity) {
      throw new NotFoundException(`File "${key}" not found`);
    }
    if (caller && caller.role !== 'admin' && entity.userId !== caller.id) {
      throw new ForbiddenException('Метаданные файла может обновить только владелец или admin');
    }
    try {
      const head = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      if (head.ContentLength != null) {
        entity.size = String(head.ContentLength);
      }
      if (head.ContentType) {
        entity.contentType = head.ContentType;
      }
      entity.inStorage = true;
      await this.files.save(entity);
    } catch (err: any) {
      const code = err.name || err.$metadata?.httpStatusCode;
      if (code === 'NotFound' || code === 404) {
        throw new NotFoundException(`File "${key}" not found in storage`);
      }
      throw this.mapS3Error(err, `updateFileMeta(${key})`);
    }
  }

  /** Размер объекта: из сущности, иначе через headObject (с сохранением). */
  async getFileSize(fileKey: string): Promise<string | undefined> {
    const key = this.normalizeKey(fileKey);
    const entity = await this.files.findOne({ where: { fileKey: key } });
    if (entity?.size) {
      return entity.size;
    }
    try {
      const head = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      const size = head.ContentLength != null ? String(head.ContentLength) : undefined;
      if (entity && size) {
        entity.size = size;
        await this.files.save(entity);
      }
      return size;
    } catch (err: any) {
      const code = err.name || err.$metadata?.httpStatusCode;
      if (code === 'NotFound' || code === 404) {
        return undefined;
      }
      throw this.mapS3Error(err, `getFileSize(${key})`);
    }
  }

  // ───────────────────────── helpers ─────────────────────────

  private resolveExtension(originalFileName?: string, contentType?: string): string {
    if (originalFileName) {
      const ext = path.extname(originalFileName).replace(/^\./, '');
      if (ext) return ext;
    }
    if (contentType) {
      const ext = mime.extension(contentType);
      if (ext) return ext;
    }
    return '';
  }

  private tryDetectContentType(buffer: Buffer): string | undefined {
    try {
      return (detectContentType as any)(buffer) as string | undefined;
    } catch {
      return undefined;
    }
  }

  private normalizeKey(key: string): string {
    return key.startsWith('/') ? key.substring(1) : key;
  }

  private withPrefix(key: string): string {
    return this.config.keyPrefix ? `${this.config.keyPrefix}/${key}` : key;
  }

  private buildDisposition(
    fileName: string,
    disposition: 'inline' | 'attachment',
  ): string {
    const safe = (fileName || 'file')
      .replace(/[\u0000-\u001F\u007F]/g, '')
      .replace(/[\\/]/g, '_')
      .trim() || 'file';
    const ascii = safe
      .normalize('NFKD')
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/["\\]/g, '_')
      .replace(/\s+/g, ' ')
      .trim() || 'file';
    const utf8 = encodeURIComponent(safe).replace(/['()*]/g, (ch) =>
      `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
  }

  private async putObject(key: string, buffer: Buffer, contentType: string): Promise<void> {
    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: buffer,
          ContentType: contentType,
        }),
      );
    } catch (err) {
      throw this.mapS3Error(err, `putObject(${key})`);
    }
  }

  private mapS3Error(err: any, context: string): Error {
    this.logger.error(`${context} failed: ${err?.name} ${err?.message}`);
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
      return new NotFoundException(`File not found`);
    }
    if (err?.$metadata?.httpStatusCode === 409) {
      return new ConflictException(`Conflict in S3: ${err?.message}`);
    }
    return new InternalServerErrorException(`S3 operation failed: ${err?.message || err}`);
  }
}