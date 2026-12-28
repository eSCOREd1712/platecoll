import { Module, OnModuleInit } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { BrandingModule } from './branding/branding.module';
import { FilesModule } from './files/files.module';
import { VersionModule } from './version/version.module';
import { HealthModule } from './health/health.module';
import { CatalogModule } from './catalog/catalog.module';
import { CollectionsModule } from './collections/collections.module';
import { MessagesModule } from './messages/messages.module';
import { FeedbackModule } from './feedback/feedback.module';
import { ImportModule } from './import/import.module';
import { I18nModule } from './i18n/i18n.module';
import { SettingsModule } from './settings/settings.module';
import { ListingsModule } from './listings/listings.module';
import { AuditModule } from './audit/audit.module';
import { BacklogModule } from './backlog/backlog.module';
import { UsersService } from './users/users.service';
import { assertAdminPasswordPolicy } from './env';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    UsersModule,
    BrandingModule,
    FilesModule,
    VersionModule,
    HealthModule,
    CatalogModule,
    CollectionsModule,
    MessagesModule,
    FeedbackModule,
    ImportModule,
    I18nModule,
    SettingsModule,
    ListingsModule,
    AuditModule,
    BacklogModule,
  ],
})
export class AppModule implements OnModuleInit {
  constructor(
    private readonly usersService: UsersService,
  ) {}

  async onModuleInit() {
    // Seed default admin on startup if no users exist
    await this.seedAdmin();
    console.log('Database seeded if needed.');
  }

  private async seedAdmin() {
    const count = await this.usersService.count();
    if (count.total > 0) return;

    // Ponytail-audit 2026-12-28 (item 5): in production without ADMIN_PASSWORD,
    // refuse to seed admin/admin (same policy as JWT_SECRET, see env.ts).
    assertAdminPasswordPolicy();

    const login = process.env.ADMIN_LOGIN || 'admin';
    const password = process.env.ADMIN_PASSWORD || 'admin';

    try {
      await this.usersService.create({ login, password, role: 'admin' });
      console.log(`Admin "${login}" created (password: ${password})`);
    } catch {
      // User already exists (race condition during seed)
      console.log(`Admin "${login}" already exists.`);
    }
  }
}
