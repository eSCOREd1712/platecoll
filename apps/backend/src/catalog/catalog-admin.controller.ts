import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { CatalogAdminService } from './catalog-admin.service';
import { CatalogService } from './catalog.service';
import { CreateCountryDto, UpdateCountryDto } from './dto/country.dto';
import { CreatePeriodDto, UpdatePeriodDto } from './dto/period.dto';
import {
  CreatePlateTypeDto,
  SetRarityDto,
  UpdatePlateTypeDto,
} from './dto/plate-type.dto';
import { CreateTypeCategoryDto, UpdateTypeCategoryDto } from './dto/type-category.dto';
import {
  AddGroupMemberDto,
  CreateCountryGroupDto,
  UpdateCountryGroupDto,
} from './dto/country-group.dto';
import { CreateAttributeDefDto, UpdateAttributeDefDto } from './dto/attribute-def.dto';
import { BulkIdsDto, BulkRarityDto } from './dto/bulk.dto';

interface AdminRequest {
  user: { id: number };
}

/**
 * Admin-CRUD каталога (задача 03 п.2): только role='admin' (иначе 403),
 * audit_log пишется при успешной мутации (после коммита); упавший аудит не откатывает мутацию.
 * GET-справочники (категории/группы/defs) — только чтение, без аудита.
 *
 * Методы POST/PATCH/DELETE не пересекаются с публичными GET того же пути
 * (/catalog/types/:slug — GET публичный; POST /catalog/types/:id/rarity — admin).
 */
@Controller('catalog')
@UseGuards(JwtAuthGuard, AdminGuard)
export class CatalogAdminController {
  constructor(
    private readonly admin: CatalogAdminService,
    private readonly catalog: CatalogService,
  ) {}

  // ---- Страны ----

  @Post('countries')
  createCountry(@Body() dto: CreateCountryDto, @Request() req: AdminRequest) {
    return this.admin.createCountry(dto, req.user.id);
  }

  @Patch('countries/:id')
  updateCountry(@Param('id') id: string, @Body() dto: UpdateCountryDto, @Request() req: AdminRequest) {
    return this.admin.updateCountry(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('countries/:id')
  deleteCountry(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deleteCountry(parseInt(id, 10), req.user.id);
  }

  // ---- Периоды ----

  @Post('periods')
  createPeriod(@Body() dto: CreatePeriodDto, @Request() req: AdminRequest) {
    return this.admin.createPeriod(dto, req.user.id);
  }

  @Patch('periods/:id')
  updatePeriod(@Param('id') id: string, @Body() dto: UpdatePeriodDto, @Request() req: AdminRequest) {
    return this.admin.updatePeriod(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('periods/:id')
  deletePeriod(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deletePeriod(parseInt(id, 10), req.user.id);
  }

  // ---- Типы номеров ----

  @Post('types')
  createType(@Body() dto: CreatePlateTypeDto, @Request() req: AdminRequest) {
    return this.admin.createPlateType(dto, req.user.id);
  }

  // ---- Bulk (задача 20) ----
  // ВАЖНО: объявлены ДО 'types/:id' — иначе express-маршрутизация перехватит
  // literal-сегмент 'bulk' как :id и получит NaN/404 вместо bulk-обработки.

  /** Bulk ручная редкость: до 500 типов одним запросом; override=true по умолчанию. */
  @Post('types/rarity/bulk')
  bulkSetRarity(@Body() dto: BulkRarityDto, @Request() req: AdminRequest) {
    return this.admin.bulkSetRarity(dto, req.user.id);
  }

  /** Bulk удаление: только типы без экземпляров; занятые → 409 {blocked}. */
  @Delete('types/bulk')
  bulkDeleteTypes(@Body() dto: BulkIdsDto, @Request() req: AdminRequest) {
    return this.admin.bulkDeleteTypes(dto, req.user.id);
  }

  @Patch('types/:id')
  updateType(@Param('id') id: string, @Body() dto: UpdatePlateTypeDto, @Request() req: AdminRequest) {
    return this.admin.updatePlateType(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('types/:id')
  deleteType(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deletePlateType(parseInt(id, 10), req.user.id);
  }

  /** Ручная редкость: rarity_manual=true (приоритет над автопересчётом, задача 09). */
  @Post('types/:id/rarity')
  setRarity(@Param('id') id: string, @Body() dto: SetRarityDto, @Request() req: AdminRequest) {
    return this.admin.setRarity(parseInt(id, 10), dto.rarity, req.user.id);
  }

  /**
   * Задача A4: все известные фото типа — эталон из БД (referenceUrl на публичный
   * стрим /catalog/types/:slug/reference) + photoUrl манифеста по sourceRef.
   * Только реальные URL; привязка внешнего URL как эталона — задача 21 (MinIO).
   */
  @Get('types/:slug/photos')
  getTypePhotos(@Param('slug') slug: string) {
    return this.catalog.getTypePhotos(slug);
  }

  // ---- Категории типы ----
  // GET /catalog/categories перенесён в публичный CatalogController (задача 12,
  // решение оркестратора) — дубль маршрута в admin-контроллере убран, иначе
  // express-роутинг оставил бы только первый зарегистрированный.

  @Post('categories')
  createCategory(@Body() dto: CreateTypeCategoryDto, @Request() req: AdminRequest) {
    return this.admin.createCategory(dto, req.user.id);
  }

  @Patch('categories/:id')
  updateCategory(@Param('id') id: string, @Body() dto: UpdateTypeCategoryDto, @Request() req: AdminRequest) {
    return this.admin.updateCategory(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('categories/:id')
  deleteCategory(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deleteCategory(parseInt(id, 10), req.user.id);
  }

  // ---- Группы стран (+членство) ----

  @Get('country-groups')
  listGroups() {
    return this.admin.listGroups();
  }

  @Get('country-groups/:id')
  getGroup(@Param('id') id: string) {
    return this.admin.getGroup(parseInt(id, 10));
  }

  @Post('country-groups')
  createGroup(@Body() dto: CreateCountryGroupDto, @Request() req: AdminRequest) {
    return this.admin.createGroup(dto, req.user.id);
  }

  @Patch('country-groups/:id')
  updateGroup(@Param('id') id: string, @Body() dto: UpdateCountryGroupDto, @Request() req: AdminRequest) {
    return this.admin.updateGroup(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('country-groups/:id')
  deleteGroup(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deleteGroup(parseInt(id, 10), req.user.id);
  }

  @Post('country-groups/:id/members')
  addGroupMember(@Param('id') id: string, @Body() dto: AddGroupMemberDto, @Request() req: AdminRequest) {
    return this.admin.addGroupMember(parseInt(id, 10), dto.countryId, req.user.id);
  }

  @Delete('country-groups/:id/members/:countryId')
  removeGroupMember(
    @Param('id') id: string,
    @Param('countryId') countryId: string,
    @Request() req: AdminRequest,
  ) {
    return this.admin.removeGroupMember(parseInt(id, 10), parseInt(countryId, 10), req.user.id);
  }

  // ---- Определения атрибутов ----

  @Get('attribute-defs')
  listAttributeDefs() {
    return this.admin.listAttributeDefs();
  }

  @Get('attribute-defs/:id')
  getAttributeDef(@Param('id') id: string) {
    return this.admin.getAttributeDef(parseInt(id, 10));
  }

  @Post('attribute-defs')
  createAttributeDef(@Body() dto: CreateAttributeDefDto, @Request() req: AdminRequest) {
    return this.admin.createAttributeDef(dto, req.user.id);
  }

  @Patch('attribute-defs/:id')
  updateAttributeDef(@Param('id') id: string, @Body() dto: UpdateAttributeDefDto, @Request() req: AdminRequest) {
    return this.admin.updateAttributeDef(parseInt(id, 10), dto, req.user.id);
  }

  @Delete('attribute-defs/:id')
  deleteAttributeDef(@Param('id') id: string, @Request() req: AdminRequest) {
    return this.admin.deleteAttributeDef(parseInt(id, 10), req.user.id);
  }
}
