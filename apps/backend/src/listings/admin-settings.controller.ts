import { Body, Controller, Get, Put, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { AuditService } from '../audit/audit.service';
import { RatesService } from './rates.service';
import { SettingsService } from './settings.service';
import { UpdateRateSettingsDto } from './dto/update-rate-settings.dto';

interface AdminRequest {
  user: { id: number };
}

/**
 * Курсы и настройки валют (задача 06):
 * - GET /api/admin/settings/rates — текущие настройки + эффективные курсы (admin);
 * - PUT /api/admin/settings/rates — правка ручного курса/% (admin, аудит в audit_log).
 *
 * Публичный GET /api/rates/current — в RatesPublicController (тот же модуль).
 */
@Controller('admin/settings')
@UseGuards(JwtAuthGuard, AdminGuard)
export class AdminSettingsController {
  constructor(
    private readonly rates: RatesService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  @Get('rates')
  async getRates() {
    const [stored, effective] = await Promise.all([
      this.settings.getRateSettings(),
      this.rates.getCurrentRates(),
    ]);
    return { ...stored, effective };
  }

  @Put('rates')
  async updateRates(@Body() dto: UpdateRateSettingsDto, @Request() req: AdminRequest) {
    const updated = await this.settings.updateRateSettings(dto, req.user.id);
    // Аудит мутации (после успешной записи; упавший аудит не откатывает мутацию — как в catalog).
    await this.audit.log(req.user.id, 'update', 'app_setting', null, {
      rateUsdManual: updated.rateUsdManual,
      rateEurManual: updated.rateEurManual,
      rateMarginPercent: updated.rateMarginPercent,
    });
    return updated;
  }
}