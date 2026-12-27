import { Controller, Get } from '@nestjs/common';
import { RatesService } from './rates.service';

/**
 * Публичные курсы (задача 06): GET /api/rates/current — без авторизации.
 * Эффективный курс = (ручной админа | кэш ЦБ) × (1 + margin%/100), округление вверх до 2 знаков.
 * Фронт (PriceTag, задача 11/12) конвертирует priceRub → USD/EUR по этим курсам.
 */
@Controller('rates')
export class RatesPublicController {
  constructor(private readonly rates: RatesService) {}

  @Get('current')
  getCurrent() {
    return this.rates.getCurrentRates();
  }
}