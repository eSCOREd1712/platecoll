import {
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { Response } from 'express';
import { UPLOAD_MAX_FILE_SIZE_MB } from './file.utils';

/**
 * Глобальный фильтр ошибок загрузки (задача 19, M3):
 * - сырые ошибки multer (LIMIT_*) → 400 Bad Request;
 * - OVERSIZE через FileInterceptor: platform-express конвертирует LIMIT_FILE_SIZE
 *   в PayloadTooLargeException(413 «File too large»), а требование задачи — 400,
 *   поэтому маппим именно этот случай (прочие 413/HttpException не трогаем);
 * - ошибки express/body-parser ({statusCode, message}, не HttpException —
 *   например, 413 на JSON больше дефолтных 100kb express) форматируются как
 *   в стандартном BaseExceptionFilter;
 * - всё прочее — 500 без утечки деталей (+ лог).
 * Регистрируется через app.useGlobalFilters в main.ts.
 */
@Catch()
export class MulterLimitFilter implements ExceptionFilter {
  private readonly logger = new Logger(MulterLimitFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) return;

    const sizeExceeded = (): void => {
      const status = 400;
      res.status(status).json({
        statusCode: status,
        message: `Размер файла превышает лимит ${UPLOAD_MAX_FILE_SIZE_MB} МБ`,
        error: 'Bad Request',
      });
    };

    const err = exception as { name?: string; code?: string } | null;
    const isMulterLimit =
      err?.name === 'MulterError' ||
      (typeof err?.code === 'string' && err.code.startsWith('LIMIT_'));
    if (isMulterLimit) {
      sizeExceeded();
      return;
    }

    // LIMIT_FILE_SIZE, преобразованный platform-express в 413 (см. docblock).
    if (
      exception instanceof PayloadTooLargeException &&
      /file too large/i.test(String(exception.message))
    ) {
      sizeExceeded();
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      res.status(status).json(
        typeof body === 'object' && body !== null
          ? body
          : { statusCode: status, message: body },
      );
      return;
    }

    // http-ошибки уровня express/body-parser: {statusCode|status, message}.
    const httpish = exception as { statusCode?: number; status?: number; message?: string } | null;
    const status = Number(httpish?.statusCode ?? httpish?.status ?? 0);
    if (status >= 400 && status < 600 && httpish?.message) {
      res.status(status).json({ statusCode: status, message: httpish.message });
      return;
    }

    this.logger.error(exception instanceof Error ? exception : new Error(String(exception)));
    res.status(500).json({ statusCode: 500, message: 'Internal server error' });
  }
}