import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../auth/public.decorator';
import { CatalogService } from './catalog.service';
import { TypeFilterQueryDto } from './dto/type-filter.dto';
import { FileService } from '../files/file.service';

/**
 * Публичное чтение каталога (ТЗ §5.1): без авторизации.
 * Все пути под /api (глобальный префикс в main.ts).
 */
@Controller('catalog')
@Public()
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly files: FileService,
  ) {}

  /**
   * Сетка континентов каталога (перестройка «Континент → Страна», решение
   * 2026-12-27): {code, nameRu, nameEn, countriesCount, typesCount} × 6
   * (5 континентов WLP + 'other' для general/NULL). Публичный счётчик — витрина /catalog.
   */
  @Get('continents')
  getContinents() {
    return this.catalog.getContinents();
  }

  /**
   * Список стран; ?continent=af|am|as|eu|oc|other|general — фильтр по континенту;
   * ?sort=ru|en — сортировка по nameRu/nameEn (default ru, решение 2026-12-28).
   */
  @Get('countries')
  getCountries(@Query('continent') continent?: string, @Query('sort') sort?: string) {
    return this.catalog.getCountries(continent, sort);
  }

  /**
   * Публичный список категорий типов (решение оркестратора, задача 12):
   * id/slug/nameRu/nameEn — нужен UI-фильтрам витрины и админ-каталогу.
   * Раньше категории читались только под AdminGuard (задача 03, заметка чеkера).
   */
  @Get('categories')
  getCategories() {
    return this.catalog.getPublicCategories();
  }

  /**
   * ?sort=ru|en — сортировка периодов/регионов по локали (default ru);
   * ?regionParent=X — дети папки «X / …» (группировка племенных регионов,
   * решение 2026-12-28): [{region, regionEn, typesCount}] без префикса.
   */
  @Get('countries/:slug')
  getCountry(
    @Param('slug') slug: string,
    @Query('region') region?: string,
    @Query('sort') sort?: string,
    @Query('regionParent') regionParent?: string,
  ) {
    return this.catalog.getCountry(slug, region, sort, regionParent);
  }

  @Get('periods/:id')
  getPeriod(@Param('id') id: string) {
    return this.catalog.getPeriod(parseInt(id, 10));
  }

  @Get('types')
  getTypes(@Query() dto: TypeFilterQueryDto) {
    return this.catalog.getTypes(dto);
  }

  @Get('types/:slug')
  getType(@Param('slug') slug: string) {
    return this.catalog.getType(slug);
  }

  /**
   * Публичный стрим фото-эталона типа (задача 11, фикс дуальной проверки):
   * гость видит эталон БЕЗ JWT (раньше — files/stream под JwtAuthGuard → 401).
   * Файл резолвится ТОЛЬКО из plate_type.reference_file_id: произвольный
   * fileKey не принимается (SSRF/ACL-безопасно). Нет типа/эталона → 404.
   */
  @Get('types/:slug/reference')
  async getReference(@Param('slug') slug: string, @Res() res: Response): Promise<void> {
    const fileKey = await this.catalog.getReferenceFileKey(slug);
    await this.files.streamToResponse(fileKey, res, 'inline');
  }
}
