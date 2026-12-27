import { IsNumber, IsOptional, Max, Min } from 'class-validator';

/**
 * DTO обновления настроек курсов (admin PUT /api/admin/settings/rates).
 * Все поля опциональны; null — сброс ручного курса (вернуться к автокурсу ЦБ).
 */
export class UpdateRateSettingsDto {
  /** Ручной курс USD (RUB за 1 USD); null — сброс override. */
  @IsOptional()
  @IsNumber()
  @Min(0.0001)
  @Max(100000)
  rateUsdManual?: number | null;

  /** Ручной курс EUR (RUB за 1 EUR); null — сброс override. */
  @IsOptional()
  @IsNumber()
  @Min(0.0001)
  @Max(100000)
  rateEurManual?: number | null;

  /** Процент к курсу (дефолт 10). */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  rateMarginPercent?: number;
}