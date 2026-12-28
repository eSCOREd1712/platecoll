import * as fs from 'fs';
import * as path from 'path';

/**
 * Манифест фото «нет S3» (задача 21):apply без сконфигурированного S3 не
 * скачивает фото, а собирает URL-ы эталонов сюда — {generatedAt, entries},
 * merge по typeRef (=sourceRef типа). Файл apps/backend/data/photo-availability.json
 * вне git (apps/backend/data/ в .gitignore).
 */
export interface PhotoManifestEntry {
  /** Уникальный ключ типа: <pageUrl>#<anchor> (= ParsedTypeRecord.sourceRef). */
  typeRef: string;
  /** Абсолютный URL фото-эталога источника. */
  photoUrl: string;
}

export interface PhotoManifest {
  generatedAt: string;
  entries: PhotoManifestEntry[];
}

/** Режим обработки фото при apply: auto|skip|s3 (env IMPORT_PHOTO_MODE, default auto). */
export type ImportPhotoModeInput = string | undefined;
export type ResolvedImportPhotoMode = 'skip' | 's3';

/**
 * Разрешение режима (задача 21): явный skip/s3 приоритетнее конфига; auto (и
 * невалидное значение) → s3 если S3 настроен, иначе skip+манифест.
 */
export function resolvePhotoMode(modeRaw: ImportPhotoModeInput, s3Configured: boolean): ResolvedImportPhotoMode {
  const mode = (modeRaw || 'auto').trim().toLowerCase();
  if (mode === 'skip') return 'skip';
  if (mode === 's3') return 's3';
  return s3Configured ? 's3' : 'skip';
}

/**
 * Путь к манифесту: env PHOTO_MANIFEST_PATH или <backend>/data/photo-availability.json.
 * __dirname надёжнее cwd: src/import (dev/test) и dist/import (prod) лежат на два
 * уровня ниже apps/backend в обоих случаях.
 */
export function photoManifestPath(): string {
  if (process.env.PHOTO_MANIFEST_PATH) return path.resolve(process.env.PHOTO_MANIFEST_PATH);
  return path.resolve(__dirname, '..', '..', 'data', 'photo-availability.json');
}

/** Прочитать существующий манифест; нет файла / битый JSON → null (пишем заново). */
function readManifestFile(filePath: string): PhotoManifest | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PhotoManifest>;
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    const entries = parsed.entries.filter(
      (e): e is PhotoManifestEntry =>
        !!e && typeof e.typeRef === 'string' && typeof e.photoUrl === 'string',
    );
    return { generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : '', entries };
  } catch {
    return null;
  }
}

/**
 * Чтение манифеста для запросов (фото-ссылки типа в админке, задача A4);
 * путь по умолчанию = photoManifestPath(). Нет файла / битый JSON → null.
 */
export function readPhotoManifest(filePath?: string): PhotoManifest | null {
  return readManifestFile(filePath ?? photoManifestPath());
}

/**
 * Дописать записи в манифест: merge по typeRef (новая запись перекрывает старую,
 * порядок — по первому появлению), generatedAt обновляется. Бросает при ошибке
 * записи — вызывающий решает судьбу джобы (у нас: логируем, джобу не роняем).
 */
export function writePhotoManifest(filePath: string, newEntries: PhotoManifestEntry[]): PhotoManifest {
  const existing = readManifestFile(filePath);
  const merged = new Map<string, PhotoManifestEntry>();
  for (const e of existing?.entries ?? []) merged.set(e.typeRef, e);
  for (const e of newEntries) merged.set(e.typeRef, e);
  const manifest: PhotoManifest = {
    generatedAt: new Date().toISOString(),
    entries: [...merged.values()],
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}