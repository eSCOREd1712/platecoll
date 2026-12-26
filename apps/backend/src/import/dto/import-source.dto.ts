import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

/** Адapters из реестра (задача 04): WLP — основной, avtonomer/francoplaque — заготовки. */
export const IMPORT_ADAPTERS = ['worldlicenseplates', 'francoplaque', 'avtonomer', 'custom'] as const;

/** POST /api/import/sources — добавить референс-источник. */
export class CreateImportSourceDto {
  @IsString()
  @MaxLength(256)
  name: string;

  /** Базовый URL источника (http/https; host попадёт в SSRF-whitelist). */
  @IsUrl({ require_tld: false })
  @MaxLength(512)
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
  @IsUrl({ require_tld: false })
  @MaxLength(512)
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