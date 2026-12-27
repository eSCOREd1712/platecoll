import { Injectable, Module, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CountryEntity } from './entities/country.entity';
import { PeriodEntity } from './entities/period.entity';
import { TypeCategoryEntity } from './entities/type-category.entity';
import { PlateTypeEntity } from './entities/plate-type.entity';
import { PlateTypeAttributeDefEntity } from './entities/plate-type-attribute-def.entity';
import { CountryGroupEntity } from './entities/country-group.entity';
import { CountryGroupMemberEntity } from './entities/country-group-member.entity';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';
import { UserEntity } from '../users/entities/user.entity';
import { AuditModule } from '../audit/audit.module';
import { I18nModule } from '../i18n/i18n.module';
import { FilesModule } from '../files/files.module';
import { CatalogService } from './catalog.service';
import { CatalogAdminService } from './catalog-admin.service';
import { CatalogController } from './catalog.controller';
import { CatalogAdminController } from './catalog-admin.controller';

/** Системные категории типов (seed; соответствие заголовкам секций WLP, ТЗ §5.1). */
export const SYSTEM_TYPE_CATEGORIES: Array<
  Pick<TypeCategoryEntity, 'slug' | 'nameRu' | 'nameEn'>
> = [
  { slug: 'civil', nameRu: 'Гражданские', nameEn: 'Civilian' },
  { slug: 'diplomatic', nameRu: 'Дипломатические', nameEn: 'Diplomatic' },
  { slug: 'military', nameRu: 'Военные', nameEn: 'Military' },
  { slug: 'police', nameRu: 'Полиция / официальные', nameEn: 'Police / Official' },
];

/**
 * Seed системных TypeCategory по образцу seed'а админа в AppModule.onModuleInit:
 * идемпотентно (only-if-missing by slug), при старте приложения.
 */
@Injectable()
export class CatalogSeedService implements OnModuleInit {
  constructor(
    @InjectRepository(TypeCategoryEntity)
    private readonly typeCategories: Repository<TypeCategoryEntity>,
  ) {}

  async onModuleInit(): Promise<void> {
    const existing = await this.typeCategories.find({
      where: { slug: In(SYSTEM_TYPE_CATEGORIES.map((c) => c.slug)) },
      select: ['slug'],
    });
    const existingSlugs = new Set(existing.map((c) => c.slug));

    for (const category of SYSTEM_TYPE_CATEGORIES) {
      if (existingSlugs.has(category.slug)) continue;
      await this.typeCategories.save(
        this.typeCategories.create({ ...category, isSystem: true }),
      );
      console.log(`TypeCategory "${category.slug}" seeded.`);
    }
  }
}

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CountryEntity,
      PeriodEntity,
      TypeCategoryEntity,
      PlateTypeEntity,
      PlateTypeAttributeDefEntity,
      CountryGroupEntity,
      CountryGroupMemberEntity,
      // Для витрины getType (один join-запрос по CollectionInstance+User).
      CollectionInstanceEntity,
      UserEntity,
    ]),
    AuditModule,
    // Автоперевод контента при создании записей (задача 10).
    I18nModule,
    // Публичный стрим фото-эталона (FileService.streamToResponse), задача 11 фикс.
    FilesModule,
  ],
  controllers: [CatalogController, CatalogAdminController],
  providers: [CatalogSeedService, CatalogService, CatalogAdminService],
  exports: [TypeOrmModule],
})
export class CatalogModule {}
