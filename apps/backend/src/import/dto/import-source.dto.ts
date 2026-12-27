import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * Адаптеры из реестра (задача 04): WLP — основной, avtonomer/francoplaque —
 * заготовки, fixture — локальный HTML (AC-11, без HTTP); wikipedia —
 * кросс-чек стран/систем (задача 21).
 */
export const IMPORT_ADAPTERS = [
  'worldlicenseplates',
  'francoplaque',
  'avtonomer',
  'fixture',
  'wikipedia',
] as const;

/** POST /api/import/sources — добавить референс-источник. */
export class CreateImportSourceDto {
  @IsString()
  @MaxLength(256)
  name: string;

  /**
   * Базовый URL источника (http/https; host попадёт в SSRF-whitelist).
   * Для fixture-адаптера — file:// URL или абсолютный путь (фикстура читается
   * с диска, HTTP нет): URL-проверка class-validator для него отключена.
   */
  @IsString()
  @MaxLength(512)
  @ValidateIf((o) => o.adapter !== 'fixture')
  @IsUrl({ require_tld: false })
  url: string;

  @IsIn([...IMPORT_ADAPTERS])
  adapter: (typeof IMPORT_ADAPTERS)[number];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** PATCH /api/import/sources/:id — вкл/выкл, правка полей. */
export class UpdateImportSourceDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  @ValidateIf((o) => o.adapter !== 'fixture')
  @IsUrl({ require_tld: false })
  url?: string;

  @IsOptional()
  @IsIn([...IMPORT_ADAPTERS])
  adapter?: (typeof IMPORT_ADAPTERS)[number];

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}