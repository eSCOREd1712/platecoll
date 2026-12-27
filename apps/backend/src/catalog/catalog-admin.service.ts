import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, FindOptionsWhere, In, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { CountryEntity } from './entities/country.entity';
import { PeriodEntity } from './entities/period.entity';
import { TypeCategoryEntity } from './entities/type-category.entity';
import { PlateTypeEntity } from './entities/plate-type.entity';
import { PlateTypeAttributeDefEntity } from './entities/plate-type-attribute-def.entity';
import { CountryGroupEntity } from './entities/country-group.entity';
import { CountryGroupMemberEntity } from './entities/country-group-member.entity';
import { slugify } from './slug.util';
import { CreateCountryDto, UpdateCountryDto } from './dto/country.dto';
import { CreatePeriodDto, UpdatePeriodDto } from './dto/period.dto';
import { CreatePlateTypeDto, UpdatePlateTypeDto } from './dto/plate-type.dto';
import { CreateTypeCategoryDto, UpdateTypeCategoryDto } from './dto/type-category.dto';
import { CreateCountryGroupDto, UpdateCountryGroupDto } from './dto/country-group.dto';
import { CreateAttributeDefDto, UpdateAttributeDefDto } from './dto/attribute-def.dto';
import { BulkIdsDto, BulkRarityDto } from './dto/bulk.dto';
import {
  validateBulkIds,
  validateBulkRarityItems,
  validateBulkSize,
  type BulkProblem,
} from './bulk.util';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';
import { IMPORT_MANAGED_FIELDS } from '../import/import-apply.service';
import { TranslationService } from '../i18n/translation.service';

/**
 * Admin-CRUD справочника (задача 03 п.2): страны/периоды/типы/категории/группы/defs
 * + ручная редкость (rarity_manual=true, приоритет над автопересчётом — задача 09).
 * Каждая мутация пишет audit_log. Unique-конфликт → 409, битый FK → 400.
 */
@Injectable()
export class CatalogAdminService {
  constructor(
    @InjectRepository(CountryEntity)
    private readonly countries: Repository<CountryEntity>,
    @InjectRepository(PeriodEntity)
    private readonly periods: Repository<PeriodEntity>,
    @InjectRepository(TypeCategoryEntity)
    private readonly categories: Repository<TypeCategoryEntity>,
    @InjectRepository(PlateTypeEntity)
    private readonly plateTypes: Repository<PlateTypeEntity>,
    @InjectRepository(PlateTypeAttributeDefEntity)
    private readonly attributeDefs: Repository<PlateTypeAttributeDefEntity>,
    @InjectRepository(CountryGroupEntity)
    private readonly groups: Repository<CountryGroupEntity>,
    @InjectRepository(CountryGroupMemberEntity)
    private readonly groupMembers: Repository<CountryGroupMemberEntity>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly translations: TranslationService,
  ) {}

  // ---- Страны ----

  async createCountry(dto: CreateCountryDto, actorId: number): Promise<CountryEntity> {
    const slug = await this.resolveSlug(this.countries, dto.slug, dto.nameRu || dto.nameEn || '');
    try {
      const saved = await this.countries.save(this.countries.create({ ...dto, slug }));
      await this.audit.log(actorId, 'create', 'country', saved.id, { slug });
      // Автоперевод названия ru→en в фоне (задача 10); ошибки не валят CRUD.
      this.translations.scheduleTranslate('country', saved.id, 'name', dto.nameRu);
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updateCountry(id: number, dto: UpdateCountryDto, actorId: number): Promise<CountryEntity> {
    const country = await this.mustFind(this.countries, id, 'Страна');
    Object.assign(country, dto);
    try {
      const saved = await this.countries.save(country);
      await this.audit.log(actorId, 'update', 'country', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async deleteCountry(id: number, actorId: number): Promise<{ deleted: true }> {
    const country = await this.mustFind(this.countries, id, 'Страна');
    try {
      await this.countries.remove(country);
      await this.audit.log(actorId, 'delete', 'country', id, { slug: country.slug });
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  // ---- Периоды ----

  async createPeriod(dto: CreatePeriodDto, actorId: number): Promise<PeriodEntity> {
    await this.mustFind(this.countries, dto.countryId, 'Страна');
    try {
      const saved = await this.periods.save(this.periods.create({ ...dto }));
      await this.audit.log(actorId, 'create', 'period', saved.id, { countryId: dto.countryId });
      this.translations.scheduleTranslate('period', saved.id, 'title', dto.titleRu);
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updatePeriod(id: number, dto: UpdatePeriodDto, actorId: number): Promise<PeriodEntity> {
    const period = await this.mustFind(this.periods, id, 'Период');
    if (dto.countryId !== undefined) {
      await this.mustFind(this.countries, dto.countryId, 'Страна');
    }
    Object.assign(period, dto);
    try {
      const saved = await this.periods.save(period);
      await this.audit.log(actorId, 'update', 'period', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async deletePeriod(id: number, actorId: number): Promise<{ deleted: true }> {
    const period = await this.mustFind(this.periods, id, 'Период');
    try {
      await this.periods.remove(period);
      await this.audit.log(actorId, 'delete', 'period', id, null);
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  // ---- Категории типов ----

  /** GET /api/catalog/categories — список категорий (чтение; аудит не пишется). */
  async listCategories(): Promise<TypeCategoryEntity[]> {
    return this.categories.find({ order: { id: 'ASC' } });
  }

  /** GET /api/catalog/categories/:id */
  async getCategory(id: number): Promise<TypeCategoryEntity> {
    return this.mustFind(this.categories, id, 'Категория');
  }

  async createCategory(dto: CreateTypeCategoryDto, actorId: number): Promise<TypeCategoryEntity> {
    const slug = await this.resolveSlug(this.categories, dto.slug, dto.nameRu || dto.nameEn || '');
    try {
      // nameEn в DTO опущен, но колонка NOT NULL — дефолт от nameRu (seed всегда даёт оба).
      const saved = await this.categories.save(
        this.categories.create({ ...dto, slug, nameEn: dto.nameEn ?? dto.nameRu }),
      );
      await this.audit.log(actorId, 'create', 'type_category', saved.id, { slug });
      this.translations.scheduleTranslate('type_category', saved.id, 'name', dto.nameRu);
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updateCategory(id: number, dto: UpdateTypeCategoryDto, actorId: number): Promise<TypeCategoryEntity> {
    const category = await this.mustFind(this.categories, id, 'Категория');
    Object.assign(category, dto);
    try {
      const saved = await this.categories.save(category);
      await this.audit.log(actorId, 'update', 'type_category', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async deleteCategory(id: number, actorId: number): Promise<{ deleted: true }> {
    const category = await this.mustFind(this.categories, id, 'Категория');
    if (category.isSystem) {
      throw new BadRequestException('Системную категорию удалить нельзя');
    }
    try {
      await this.categories.remove(category);
      await this.audit.log(actorId, 'delete', 'type_category', id, { slug: category.slug });
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  // ---- Типы номеров ----

  async createPlateType(dto: CreatePlateTypeDto, actorId: number): Promise<PlateTypeEntity> {
    const period = await this.mustFind(this.periods, dto.periodId, 'Период');
    const category = await this.mustFind(this.categories, dto.typeCategoryId, 'Категория');

    let slug: string;
    if (dto.slug) {
      await this.assertSlugFree(this.plateTypes, dto.slug);
      slug = dto.slug;
    } else {
      const country = await this.countries.findOne({ where: { id: period.countryId } });
      const base = [country?.slug, period.fromYear, period.toYear, category.slug]
        .filter((v) => v !== null && v !== undefined)
        .join('-');
      slug = await this.uniqueSlug(this.plateTypes, slugify(base));
    }

    try {
      const created = this.plateTypes.create({ ...dto, slug });
      // Явная rarity через generic CRUD → помечаем manual (решение ревью задачи 09):
      // автопересчёт не перетрёт вручную заданный балл.
      if (dto.rarity !== undefined) created.rarityManual = true;
      const saved = await this.plateTypes.save(created);
      await this.audit.log(actorId, 'create', 'plate_type', saved.id, { slug });
      // Описание типа из attrsJsonb — в очередь автоперевода (задача 10).
      const description = dto.attrsJsonb?.description;
      if (typeof description === 'string') {
        this.translations.scheduleTranslate('plate_type', saved.id, 'description', description);
      }
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updatePlateType(id: number, dto: UpdatePlateTypeDto, actorId: number): Promise<PlateTypeEntity> {
    const type = await this.mustFind(this.plateTypes, id, 'Тип');
    // Ручные правки managed-полей помечаем в editedFields (merge, не замена):
    // повторный импорт не перетрёт их (applyImportUpdate пропускает такие поля).
    const edited = this.changedManagedFields(type, dto);
    Object.assign(type, dto);
    // Manual-override: явная rarity в dto приоритетнее автопересчёта (задача 09).
    if (dto.rarity !== undefined) type.rarityManual = true;
    if (edited.length > 0) {
      type.editedFields = [...new Set([...(type.editedFields ?? []), ...edited])];
    }
    try {
      const saved = await this.plateTypes.save(type);
      await this.audit.log(actorId, 'update', 'plate_type', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  /**
   * Имена managed-полей (IMPORT_MANAGED_FIELDS), в которых dto РЕАЛЬНО меняет
   * значение существующей записи. Поля вне managed-списка (form/rarity/slug)
   * импорт и так не трогает — в editedFields не пишем.
   */
  private changedManagedFields(existing: PlateTypeEntity, dto: UpdatePlateTypeDto): string[] {
    const changed: string[] = [];
    for (const field of IMPORT_MANAGED_FIELDS) {
      const next = (dto as Record<string, unknown>)[field];
      if (next === undefined) continue;
      // SAFETY: field ограничен IMPORT_MANAGED_FIELDS — подмножеством полей
      // PlateTypeEntity; чтение через Record<string, unknown> безопасно.
      const prev = (existing as unknown as Record<string, unknown>)[field];
      if (JSON.stringify(next) !== JSON.stringify(prev)) changed.push(field);
    }
    return changed;
  }

  async deletePlateType(id: number, actorId: number): Promise<{ deleted: true }> {
    const type = await this.mustFind(this.plateTypes, id, 'Тип');
    try {
      await this.plateTypes.remove(type);
      await this.audit.log(actorId, 'delete', 'plate_type', id, { slug: type.slug });
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  /** POST /api/catalog/types/:id/rarity — ручная редкость, rarity_manual=true. */
  async setRarity(id: number, rarity: number, actorId: number): Promise<PlateTypeEntity> {
    const type = await this.mustFind(this.plateTypes, id, 'Тип');
    type.rarity = rarity;
    type.rarityManual = true;
    const saved = await this.plateTypes.save(type);
    await this.audit.log(actorId, 'set_rarity', 'plate_type', id, { rarity });
    return saved;
  }

  // ---- Bulk-операции (задача 20) ----

  /**
   * POST /api/catalog/admin/types/rarity/bulk — ручная редкость батчем (до 500).
   * override по умолчанию true → rarity + rarity_manual=true; override=false →
   * только снять rarity_manual (rarity НЕ трогаем — минимальное решение задачи 20:
   * автопересчёт задачи 09 снова берёт тип под контроль).
   * Валидация elements → 400 со списком проблемных id (батч целиком, без частичных
   * успехов); несуществующие id — не ошибка, а поле notFound. Аудит — ОДНА запись
   * на батч (ids+values в detailsJsonb). Транзакция на батч.
   */
  async bulkSetRarity(
    dto: BulkRarityDto,
    actorId: number,
  ): Promise<{ updated: number; notFound: number[] }> {
    const sizeError = validateBulkSize(dto.items?.length ?? 0);
    if (sizeError) throw new BadRequestException(sizeError);
    const override = dto.override ?? true;
    const problems: BulkProblem[] = validateBulkRarityItems(dto.items, { requireRarity: override });
    if (problems.length > 0) {
      throw new BadRequestException({
        message: `Батч отклонён: проблемных элементов ${problems.length}`,
        problems,
      });
    }

    // Дубли id в батче: последнее значение побеждает (Map сохраняет порядок вставки).
    const valueById = new Map<number, number | undefined>();
    for (const item of dto.items) valueById.set(item.id as number, item.rarity as number | undefined);
    const ids = [...valueById.keys()];

    const result = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(PlateTypeEntity);
      const found = await repo.find({ where: { id: In(ids) }, select: ['id'] });
      const foundIds = new Set(found.map((t) => t.id));
      const notFound = ids.filter((id) => !foundIds.has(id));
      let updated = 0;
      for (const id of ids) {
        if (!foundIds.has(id)) continue;
        const patch: Partial<PlateTypeEntity> = override
          ? { rarity: valueById.get(id) as number, rarityManual: true }
          : { rarityManual: false };
        const res = await repo.update(id, patch);
        updated += res.affected ?? 0;
      }
      return { updated, notFound };
    });

    await this.audit.log(actorId, 'bulk_set_rarity', 'plate_type', null, {
      override,
      items: dto.items,
      updated: result.updated,
      notFound: result.notFound,
    });
    return result;
  }

  /**
   * DELETE /api/catalog/admin/types/bulk — удаление типов батчем (до 500).
   * Занятость проверяется по collection_instance.plateTypeId (единственная внешняя
   * ссылка на plate_type в схеме). Если среди ids есть занятые — свободные всё равно
   * удаляются (решение оркестратора 2026-12-27: свободные удаляются, занятые списком — отклонение от буквы AC «без частичных успехов», осознанно), а ответ — 409 со
   * списком blocked + deleted/notFound для прозрачного состояния клиента.
   * Транзакция гарантирует всё-или-ничего для самих удалений (гонка FK → откат).
   */
  async bulkDeleteTypes(
    dto: BulkIdsDto,
    actorId: number,
  ): Promise<{ deleted: number; notFound: number[] }> {
    const sizeError = validateBulkSize(dto.ids?.length ?? 0);
    if (sizeError) throw new BadRequestException(sizeError);
    const problems: BulkProblem[] = validateBulkIds(dto.ids);
    if (problems.length > 0) {
      throw new BadRequestException({
        message: `Батч отклонён: проблемных элементов ${problems.length}`,
        problems,
      });
    }
    const ids = [...new Set(dto.ids as number[])];

    const outcome = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(PlateTypeEntity);
      const found = await repo.find({ where: { id: In(ids) }, select: ['id', 'slug'] });
      const foundIds = found.map((t) => t.id);
      const notFound = ids.filter((id) => !foundIds.includes(id));

      let blocked: number[] = [];
      if (foundIds.length > 0) {
        const rows = await manager
          .getRepository(CollectionInstanceEntity)
          .createQueryBuilder('ci')
          .select('ci.plateTypeId', 'plateTypeId')
          .where('ci.plateTypeId IN (:...ids)', { ids: foundIds })
          .groupBy('ci.plateTypeId')
          .getRawMany<{ plateTypeId: number }>();
        blocked = rows.map((r) => Number(r.plateTypeId));
      }

      const deleted = foundIds.filter((id) => !blocked.includes(id));
      if (deleted.length > 0) {
        await repo.delete({ id: In(deleted) });
      }
      return { deleted, blocked, notFound };
    });

    await this.audit.log(actorId, 'bulk_delete_plate_type', 'plate_type', null, {
      requested: ids,
      deleted: outcome.deleted,
      blocked: outcome.blocked,
      notFound: outcome.notFound,
    });
    if (outcome.blocked.length > 0) {
      throw new ConflictException({
        message: 'Не удалены: типы используются экземплярами коллекций',
        blocked: outcome.blocked,
        deleted: outcome.deleted,
        notFound: outcome.notFound,
      });
    }
    return { deleted: outcome.deleted.length, notFound: outcome.notFound };
  }

  // ---- Группы стран ----

  /** GET /api/catalog/country-groups — список групп (чтение; аудит не пишется). */
  async listGroups(): Promise<CountryGroupEntity[]> {
    return this.groups.find({ order: { id: 'ASC' } });
  }

  /** GET /api/catalog/country-groups/:id */
  async getGroup(id: number): Promise<CountryGroupEntity> {
    return this.mustFind(this.groups, id, 'Группа');
  }

  async createGroup(dto: CreateCountryGroupDto, actorId: number): Promise<CountryGroupEntity> {
    const slug = await this.resolveSlug(this.groups, dto.slug, dto.name);
    try {
      const saved = await this.groups.save(this.groups.create({ ...dto, slug }));
      await this.audit.log(actorId, 'create', 'country_group', saved.id, { slug });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updateGroup(id: number, dto: UpdateCountryGroupDto, actorId: number): Promise<CountryGroupEntity> {
    const group = await this.mustFind(this.groups, id, 'Группа');
    Object.assign(group, dto);
    try {
      const saved = await this.groups.save(group);
      await this.audit.log(actorId, 'update', 'country_group', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async deleteGroup(id: number, actorId: number): Promise<{ deleted: true }> {
    const group = await this.mustFind(this.groups, id, 'Группа');
    try {
      // Членство + группа — одной транзакцией, чтобы не осталось сиротских members.
      await this.dataSource.transaction(async (manager) => {
        await manager.delete(CountryGroupMemberEntity, { groupId: group.id });
        await manager.remove(group);
      });
      await this.audit.log(actorId, 'delete', 'country_group', id, { slug: group.slug });
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async addGroupMember(groupId: number, countryId: number, actorId: number): Promise<{ groupId: number; countryId: number }> {
    await this.mustFind(this.groups, groupId, 'Группа');
    await this.mustFind(this.countries, countryId, 'Страна');
    try {
      await this.groupMembers.insert({ groupId, countryId });
      await this.audit.log(actorId, 'create', 'country_group_member', groupId, { countryId });
      return { groupId, countryId };
    } catch (e) {
      this.rethrowDbError(e); // дубликат членства → 409
    }
  }

  async removeGroupMember(groupId: number, countryId: number, actorId: number): Promise<{ removed: true }> {
    const res = await this.groupMembers.delete({ groupId, countryId });
    if (!res.affected) throw new NotFoundException(`Членство (группа #${groupId}, страна #${countryId}) не найдено`);
    await this.audit.log(actorId, 'delete', 'country_group_member', groupId, { countryId });
    return { removed: true };
  }

  // ---- Определения атрибутов ----

  /** GET /api/catalog/attribute-defs — список определений атрибутов (чтение; аудит не пишется). */
  async listAttributeDefs(): Promise<PlateTypeAttributeDefEntity[]> {
    return this.attributeDefs.find({ order: { id: 'ASC' } });
  }

  /** GET /api/catalog/attribute-defs/:id */
  async getAttributeDef(id: number): Promise<PlateTypeAttributeDefEntity> {
    return this.mustFind(this.attributeDefs, id, 'Определение атрибута');
  }

  async createAttributeDef(dto: CreateAttributeDefDto, actorId: number): Promise<PlateTypeAttributeDefEntity> {
    if (dto.countryGroupId !== undefined) {
      await this.mustFind(this.groups, dto.countryGroupId, 'Группа');
    }
    try {
      // Аналогично createCategory: nameEn опущен → дефолт от nameRu (колонка NOT NULL).
      const saved = await this.attributeDefs.save(
        this.attributeDefs.create({ ...dto, nameEn: dto.nameEn ?? dto.nameRu }),
      );
      await this.audit.log(actorId, 'create', 'plate_type_attribute_def', saved.id, { key: dto.key });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async updateAttributeDef(id: number, dto: UpdateAttributeDefDto, actorId: number): Promise<PlateTypeAttributeDefEntity> {
    const def = await this.mustFind(this.attributeDefs, id, 'Определение атрибута');
    if (dto.countryGroupId !== undefined) {
      await this.mustFind(this.groups, dto.countryGroupId, 'Группа');
    }
    Object.assign(def, dto);
    try {
      const saved = await this.attributeDefs.save(def);
      await this.audit.log(actorId, 'update', 'plate_type_attribute_def', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async deleteAttributeDef(id: number, actorId: number): Promise<{ deleted: true }> {
    const def = await this.mustFind(this.attributeDefs, id, 'Определение атрибута');
    await this.attributeDefs.remove(def);
    await this.audit.log(actorId, 'delete', 'plate_type_attribute_def', id, { key: def.key });
    return { deleted: true };
  }

  // ---- Хелперы ----

  /** PG unique violation → 409, FK violation → 400; остальное — наружу. */
  private rethrowDbError(e: unknown): never {
    const code = (e as { code?: string } | null)?.code;
    if (code === '23505') throw new ConflictException('Нарушение уникальности: запись уже существует');
    if (code === '23503') throw new BadRequestException('Связанная запись отсутствует или используется');
    throw e;
  }

  private async mustFind<T extends { id: number }>(
    repo: Repository<T>,
    id: number,
    label: string,
  ): Promise<T> {
    const entity = await repo.findOne({ where: { id } as unknown as FindOptionsWhere<T> });
    if (!entity) throw new NotFoundException(`${label} #${id} не найден(а)`);
    return entity;
  }

  /** slug: явный (конфликт → 409) либо сгенерированный (с авто-суффиксом). */
  private async resolveSlug<T extends { slug: string }>(
    repo: Repository<T>,
    explicit: string | undefined,
    nameSource: string,
  ): Promise<string> {
    if (explicit) {
      await this.assertSlugFree(repo, explicit);
      return explicit;
    }
    return this.uniqueSlug(repo, slugify(nameSource));
  }

  /** Явный slug занят → 409 (админ задаёт сам). */
  private async assertSlugFree<T extends { slug: string }>(repo: Repository<T>, slug: string): Promise<void> {
    const existing = await repo.findOne({ where: { slug } as unknown as FindOptionsWhere<T> });
    if (existing) throw new ConflictException(`slug "${slug}" уже используется`);
  }

  /** Сгенерированный slug: при занятости — суффикс -2, -3, … (до 50 попыток). */
  private async uniqueSlug<T extends { slug: string }>(repo: Repository<T>, base: string): Promise<string> {
    const seed = base || 'item';
    for (let attempt = 1; attempt <= 50; attempt++) {
      const candidate = attempt === 1 ? seed : `${seed}-${attempt}`;
      const existing = await repo.findOne({ where: { slug: candidate } as unknown as FindOptionsWhere<T> });
      if (!existing) return candidate;
    }
    throw new ConflictException('Не удалось сгенерировать уникальный slug');
  }
}
