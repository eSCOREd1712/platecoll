import { IsOptional, IsString, IsInt, Min, Max } from 'class-validator';
import { UPLOAD_MAX_FILE_SIZE_BYTES } from '../file.utils';

/** Запрос presigned PUT-URL для прямой заливки файла клиентом в S3. */
export class PresignedUploadRequestDto {
  /** Исходное имя файла — используется для генерации ключа и определения расширения. */
  @IsOptional()
  @IsString()
  originalFileName?: string;

  /**
   * MIME-тип, который клиент будет использовать в PUT. ОБЯЗАТЕЛЕН
   * (фикс дуальной проверки task19): без него whitelist MIME обходился бы —
   * presign выдавался бы под любой контент. Значение дополнительно проверяется
   * на whitelist (JPEG/PNG/WEBP) в FileService → иначе 400.
   */
  @IsString()
  contentType: string;

  /** Явный ключ объекта. Если не задан — генерируется рандомный. */
  @IsOptional()
  @IsString()
  fileKey?: string;

  /**
   * Ожидаемый размер объекта в байтах, 1..10 МБ (обязателен, фикс task19):
   * presign выдаётся под этот размер (ContentLength подписанного PUT), запись
   * в БД получает заявленный size. Фактический размер после загрузки сверяется
   * headObject'ом в update-meta.
   */
  @IsInt()
  @Min(1)
  @Max(UPLOAD_MAX_FILE_SIZE_BYTES, { message: 'Размер файла превышает лимит (10 МБ)' })
  size: number;

  /** Срок действия URL в секундах (1..3600). По умолчанию S3_UPLOAD_EXPIRES. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3600)
  expiresIn?: number;
}