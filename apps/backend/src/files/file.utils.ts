/**
 * Helpers для формирования Content-Disposition с RFC 5987 кодированием
 * не-ASCII имён: `attachment; filename="ascii-fallback"; filename*=UTF-8''<encoded>`.
 * Плюс лимиты загрузки (задача 19, M3/S1).
 */

/** Максимальный размер прям загружаемого файла (POST /api/files) — 10 МБ. */
export const UPLOAD_MAX_FILE_SIZE_MB = 10;
export const UPLOAD_MAX_FILE_SIZE_BYTES = UPLOAD_MAX_FILE_SIZE_MB * 1024 * 1024;

/**
 * Whitelist MIME фото (задача 19): минимум — те же типы, что PHOTO_MIME_TYPES
 * задачи 03 в collections.service (jpg/png/webp; 'image/jpg' — алиас jpeg).
 * PDF сознательно НЕ включён: каталог фото-ориентированный (ТЗ §4.3).
 */
export const ALLOWED_UPLOAD_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

/** Проверка MIME загрузки (регистрация + presigned-upload). */
export function isAllowedUploadMime(contentType?: string | null): boolean {
  return Boolean(contentType && ALLOWED_UPLOAD_MIME_TYPES.has(contentType.toLowerCase()));
}

/**
 * Задача 19 (S1-дубль): не-image MIME → принудительный attachment даже если
 * запрошен inline (стрим и presigned-download): защита от открытия загруженного
 * HTML/скриптов в контексте origins API.
 */
export function resolveStreamDisposition(
  requested: 'inline' | 'attachment',
  contentType?: string | null,
): 'inline' | 'attachment' {
  return requested === 'inline' && !isAllowedUploadMime(contentType)
    ? 'attachment'
    : requested;
}

/** Удаляем управляющие символы и заменяем слэши/обратные слэши на подчёркивание. */
export function sanitizeFileName(fileName: string): string {
  const cleaned = fileName
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\\/]/g, '_')
    .trim();
  return cleaned || 'file';
}

/** ASCII-совместимый fallback (не-ASCII символы → '_'). */
export function toAsciiFileName(fileName: string): string {
  const normalized = fileName
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || 'file';
}

/** RFC 5987 кодирование (encodeURIComponent + экранирование '()*). */
export function encodeRFC5987(fileName: string): string {
  return encodeURIComponent(fileName).replace(/['()*]/g, (char) => {
    return `%${char.charCodeAt(0).toString(16).toUpperCase()}`;
  });
}

/** Готовая строка Content-Disposition. */
export function buildContentDisposition(
  fileName: string,
  disposition: 'inline' | 'attachment' = 'inline',
): string {
  const safe = sanitizeFileName(fileName);
  const ascii = toAsciiFileName(safe);
  const utf8 = encodeRFC5987(safe);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}