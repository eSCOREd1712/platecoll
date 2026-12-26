import { Controller, Get, Param, Query } from '@nestjs/common';
import { Public } from '../auth/public.decorator';
import { CatalogService } from './catalog.service';
import { TypeFilterQueryDto } from './dto/type-filter.dto';

/**
 * Публичное чтение каталога (ТЗ §5.1): без авторизации.
 * Все пути под /api (глобальный префикс в main.ts).
 */
@Controller('catalog')
@Public()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('countries')
  getCountries() {
    return this.catalog.getCountries();
  }

  @Get('countries/:slug')
  getCountry(@Param('slug') slug: string) {
    return this.catalog.getCountry(slug);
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
}
