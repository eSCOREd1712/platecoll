import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { RarityService } from '../rarity/rarity.service';
import { FileEntity } from '../files/entities/file.entity';
import { isS3Configured, loadS3ConfigFromEnv } from '../files/s3.config';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { PeriodEntity } from '../catalog/entities/period.entity';
import { CountryEntity } from '../catalog/entities/country.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { CollectionInstanceEntity } from './entities/collection-instance.entity';
import { InstancePhotoEntity } from './entities/instance-photo.entity';
import { CreateInstanceDto, InstanceStatus, UpdateInstanceDto } from './dto/instance.dto';

/** Допустимые MIME фото (jpg/png/webp); 'image/jpg' — распространённый алиас jpeg. */
const PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export interface CollectionView {
  userId: number;
  counts: Record<InstanceStatus, number>;
  total: number;
  items: Array<{
    id: number;
    plateTypeId: number;
    number: string;
    status: InstanceStatus;
    priceRub: number | null;
    comment: string | null;
    photoFileIds: number[];
    /**
     * fileKey фото экземпляра (задача 22): публичная витрина рисует их через
     * /api/files/public-stream (фото экземпляров — публичный контент; ключи
     * только у файлов, реально залитых в хранилище).
     */
    photoKeys: string[];
    createdAt: Date;
    /**
     * Информация о типе для UI ЛК (задача 12): slug/регион/редкость + названия
     * категории и страны. null — если тип удалён (мягкая ссылка).
     * categoryId/countryId (задача 22) — для локализованных названий фронта
     * через публичный /api/i18n/content.
     */
    type: {
      id: number;
      slug: string;
      region: string | null;
      rarity: number | null;
      category: string | null;
      country: string | null;
      fromYear: number | null;
      toYear: number | null;
      categoryId: number | null;
      countryId: number | null;
    } | null;
  }>;
}

/**
 * Личные коллекции пользователя (задача 05): CRUD экземпляров с фото 1–2,
 * уникальность «(plateTypeId, number) среди in_collection» — сервисная проверка
 * + частичный unique-индекс UQ_collection_instance_in_collection_number как
 * backstop гонки. Публичное чтение агрегатов — getCollection(?userId);
 * витрина по типу уже покрыта CatalogService.getType (join collection_instance),
 * здесь не дублируется. Свойства чужого экземпляра → 403 (не 404).
 */
@Injectable()
export class CollectionsService {
  constructor(
    @InjectRepository(CollectionInstanceEntity)
    private readonly instances: Repository<CollectionInstanceEntity>,
    @InjectRepository(InstancePhotoEntity)
    private readonly photos: Repository<InstancePhotoEntity>,
    @InjectRepository(FileEntity)
    private readonly files: Repository<FileEntity>,
    private readonly audit: AuditService,
    private readonly rarity: RarityService,
  ) {}

  async create(dto: CreateInstanceDto, userId: number): Promise<CollectionInstanceEntity & { photoFileIds: number[] }> {
    const status: InstanceStatus = dto.status ?? 'in_collection';
    const photoIds = dto.photoFileIds ?? [];
    // «Хочу» — желание, физической пластинки нет: 0 фото допустимо (решение пользователя 2026-12-28).
    if (status !== 'want' || photoIds.length > 0) {
      await this.assertPhotosValid(photoIds, userId);
    }
    this.assertPriceRules(dto.priceRub, null, status);
    if (status === 'in_collection') {
      await this.assertUniqueInCollection(dto.plateTypeId, dto.number);
    }
    const saved = await this.saveInstance(
      this.instances.create({
        userId,
        plateTypeId: dto.plateTypeId,
        number: dto.number,
        status,
        priceRub: status === 'for_sale' ? dto.priceRub ?? null : null,
        comment: dto.comment ?? null,
      }),
    );
    if (photoIds.length > 0) await this.replacePhotos(saved.id, photoIds);
    await this.audit.log(userId, 'create', 'collection_instance', saved.id, {
      plateTypeId: dto.plateTypeId,
      number: dto.number,
      status,
    });
    // Задача 09: пересчёт только если затронут состав владельцев in_collection.
    if (status === 'in_collection') this.rarity.scheduleRecount(dto.plateTypeId);
    return Object.assign(saved, { photoFileIds: [...photoIds] });
  }

  async update(id: number, dto: UpdateInstanceDto, userId: number): Promise<CollectionInstanceEntity & { photoFileIds: number[] }> {
    const instance = await this.mustOwn(id, userId);
    // Фото валидируем ДО любых мутаций: невалидные фото → 400 без побочных эффектов.
    if (dto.photoFileIds != null && dto.photoFileIds.length > 0) {
      await this.assertPhotosValid(dto.photoFileIds, userId);
    }
    const nextStatus = dto.status ?? instance.status;
    const prevStatus = instance.status; // до applyUpdate: статус ещё прежний
    this.assertPriceRules(dto.priceRub, instance.priceRub, nextStatus);
    await this.assertUniqueOnUpdate(instance, dto, id, nextStatus);
    this.applyUpdate(instance, dto, nextStatus);
    const saved = await this.saveInstance(instance);
    let photoFileIds: number[];
    if (dto.photoFileIds != null) {
      if (dto.photoFileIds.length === 0 && nextStatus === 'want') {
        await this.photos.delete({ instanceId: id });
        photoFileIds = [];
      } else {
        await this.replacePhotos(id, dto.photoFileIds);
        photoFileIds = [...dto.photoFileIds];
      }
    } else {
      const existing = await this.photos.find({ where: { instanceId: id } });
      photoFileIds = existing.map((p) => p.fileId);
    }
    await this.audit.log(userId, 'update', 'collection_instance', id, { fields: Object.keys(dto) });
    // Пересчёт, если старый или новый статус был/стал in_collection (состав владельцев).
    if (prevStatus === 'in_collection' || nextStatus === 'in_collection') {
      this.rarity.scheduleRecount(instance.plateTypeId);
    }
    return Object.assign(saved, { photoFileIds });
  }

  async remove(id: number, userId: number): Promise<{ deleted: true }> {
    const instance = await this.mustOwn(id, userId);
    await this.photos.delete({ instanceId: id });
    await this.instances.remove(instance);
    await this.audit.log(userId, 'delete', 'collection_instance', id, { number: instance.number });
    // Пересчёт, если удалённый экземпляр был in_collection (менялся ownersCount).
    if (instance.status === 'in_collection') this.rarity.scheduleRecount(instance.plateTypeId);
    return { deleted: true };
  }

  /** Публичное чтение: GET /api/collections?userId= — счётчики по статусам + список. */
  async getCollection(userId: number): Promise<CollectionView> {
    const rows = await this.instances.find({ where: { userId }, order: { id: 'ASC' } });
    const counts: Record<InstanceStatus, number> = { in_collection: 0, want: 0, for_exchange: 0, for_sale: 0 };
    for (const r of rows) counts[r.status] += 1;
    const photoRows = rows.length
      ? await this.photos.find({ where: { instanceId: In(rows.map((r) => r.id)) }, order: { sort: 'ASC' } })
      : [];
    const byInstance = new Map<number, number[]>();
    for (const p of photoRows) {
      const list = byInstance.get(p.instanceId) ?? [];
      list.push(p.fileId);
      byInstance.set(p.instanceId, list);
    }

    // fileKey загруженных фото (задача 22): публичная витрина без денс-денси /files/:id/meta.
    // Хранилище не сконфигурировано → ключи не отдаём вовсе (фронт покажет заглушку,
    // а не битые <img> и 500 в логах).
    const s3Ready = isS3Configured(loadS3ConfigFromEnv());
    const allPhotoIds = s3Ready ? [...new Set(photoRows.map((p) => p.fileId))] : [];
    const fileRows = allPhotoIds.length
      ? await this.files.find({ where: { id: In(allPhotoIds) }, select: ['id', 'fileKey', 'inStorage'] })
      : [];
    const keyById = new Map(fileRows.filter((f) => f.inStorage).map((f) => [f.id, f.fileKey]));

    // Типы для UI (задача 12): батч without N+1.
    const typeInfos = await this.loadTypeInfos(rows.map((r) => r.plateTypeId));

    return {
      userId,
      counts,
      total: rows.length,
      items: rows.map((r) => ({
        id: r.id,
        plateTypeId: r.plateTypeId,
        number: r.number,
        status: r.status,
        priceRub: r.priceRub,
        comment: r.comment,
        photoFileIds: byInstance.get(r.id) ?? [],
        photoKeys: (byInstance.get(r.id) ?? []).map((id) => keyById.get(id)).filter((k): k is string => Boolean(k)),
        createdAt: r.createdAt,
        type: typeInfos.get(r.plateTypeId) ?? null,
      })),
    };
  }

  // ---- внутреннее ----

  /**
   * Инфо о типах для списка экземпляров (задача 12): plateTypeId → карточка типа.
   * Батч-IN-запросы без N+1: типы → категории/периоды → страны (через manager
   * репозитория экземпляров — без новых DI-зависимостей сервиса). Удалённый тип
   * → null (мягкая ссылка, architecture §3).
   */
  private async loadTypeInfos(
    plateTypeIds: number[],
  ): Promise<Map<number, CollectionView['items'][number]['type']>> {
    const result = new Map<number, CollectionView['items'][number]['type']>();
    const ids = [...new Set(plateTypeIds)];
    if (!ids.length) return result;
    const types = await this.instances.manager.find(PlateTypeEntity, { where: { id: In(ids) } });
    const catIds = [...new Set(types.map((t) => t.typeCategoryId).filter((x): x is number => x != null))];
    const cats = catIds.length
      ? await this.instances.manager.find(TypeCategoryEntity, { where: { id: In(catIds) } })
      : [];
    const catById = new Map(cats.map((c) => [c.id, c]));
    const periodIds = [...new Set(types.map((t) => t.periodId).filter((x): x is number => x != null))];
    const periods = periodIds.length
      ? await this.instances.manager.find(PeriodEntity, { where: { id: In(periodIds) } })
      : [];
    const periodById = new Map(periods.map((p) => [p.id, p]));
    const countryIds = [...new Set(periods.map((p) => p.countryId).filter((x): x is number => x != null))];
    const countries = countryIds.length
      ? await this.instances.manager.find(CountryEntity, { where: { id: In(countryIds) } })
      : [];
    const countryById = new Map(countries.map((c) => [c.id, c]));
    for (const id of ids) result.set(id, null); // удалённые типы — явный null
    for (const t of types) {
      const cat = catById.get(t.typeCategoryId);
      const per = periodById.get(t.periodId);
      const cty = per ? countryById.get(per.countryId) : undefined;
      result.set(t.id, {
        id: t.id,
        slug: t.slug,
        region: t.region,
        rarity: t.rarity == null ? null : Number(t.rarity),
        category: cat?.nameRu ?? null,
        country: cty?.nameRu ?? null,
        // Годы периода (человеческое отображение вместо slug — задача пользователя 2026-12-28).
        fromYear: per?.fromYear ?? null,
        toYear: per?.toYear ?? null,
        categoryId: cat?.id ?? null,
        countryId: per?.countryId ?? null,
      });
    }
    return result;
  }

  /**
   * Правила цены (совпадают с CHECK в БД: CK_ci_price_only_for_sale, CK_ci_price_positive):
   * price_rub допустим только у for_sale (иначе 400), а у for_sale он обязателен и > 0.
   */
  private assertPriceRules(
    priceRub: number | null | undefined,
    currentPrice: number | null,
    status: InstanceStatus,
  ): void {
    if (status !== 'for_sale') {
      if (priceRub != null) {
        throw new BadRequestException('price_rub допустим только при статусе for_sale');
      }
      return;
    }
    const finalPrice = priceRub ?? currentPrice;
    if (finalPrice == null || finalPrice <= 0) {
      throw new BadRequestException('Для статуса for_sale указана цена обязательна (> 0)');
    }
  }

  /** Уникальность при апдейте: смена номера или переход в in_collection из другого статуса. */
  private async assertUniqueOnUpdate(
    instance: CollectionInstanceEntity,
    dto: UpdateInstanceDto,
    id: number,
    nextStatus: InstanceStatus,
  ): Promise<void> {
    if (nextStatus !== 'in_collection') return;
    const numberChanged = dto.number != null && dto.number !== instance.number;
    if (!numberChanged && instance.status === 'in_collection') return;
    await this.assertUniqueInCollection(instance.plateTypeId, dto.number ?? instance.number, id);
  }

  /** Применяет поля апдейта; цена живёт только у for_sale — уход со статуса её очищает. */
  private applyUpdate(instance: CollectionInstanceEntity, dto: UpdateInstanceDto, nextStatus: InstanceStatus): void {
    if (dto.number != null) instance.number = dto.number;
    if (dto.status != null) instance.status = dto.status;
    if (dto.comment !== undefined) instance.comment = dto.comment;
    if (nextStatus === 'for_sale') {
      instance.priceRub = dto.priceRub ?? (instance.status === 'for_sale' ? instance.priceRub : null);
    } else {
      instance.priceRub = null;
    }
  }

  private async mustOwn(id: number, userId: number): Promise<CollectionInstanceEntity> {
    const instance = await this.instances.findOne({ where: { id } });
    if (!instance) throw new NotFoundException(`Экземпляр #${id} не найден`);
    if (instance.userId !== userId) throw new ForbiddenException('Экземпляр принадлежит другому пользователю');
    return instance;
  }

  /** Сервисная проверка уникальности «в коллекции»; индекс UQ_..._number — backstop. */
  private async assertUniqueInCollection(plateTypeId: number, number: string, excludeId?: number): Promise<void> {
    const qb = this.instances
      .createQueryBuilder('ci')
      .where('ci.plateTypeId = :plateTypeId', { plateTypeId })
      .andWhere('ci.number = :number', { number })
      .andWhere("ci.status = :status", { status: 'in_collection' });
    if (excludeId != null) qb.andWhere('ci.id != :excludeId', { excludeId });
    const count = await qb.getCount();
    if (count > 0) {
      throw new ConflictException('Такой номер уже состоит в коллекции этого типа (статус in_collection)');
    }
  }

  /**
   * Фото 1–2 без дубликатов: каждый file.id существует, загружен в хранилище,
   * допустимый MIME и принадлежит владельцу экземпляра (аудит 28.12 №4: без
   * проверки владения чужой приватный файл становился публичным через
   * instance_photo → public-stream). ownerId=null — импорт/админ (пропуск).
   */
  private async assertPhotosValid(photoFileIds: number[], ownerId: number | null): Promise<void> {
    if (photoFileIds.length < 1 || photoFileIds.length > 2) {
      throw new BadRequestException('У экземпляра должно быть 1–2 фото');
    }
    if (new Set(photoFileIds).size !== photoFileIds.length) {
      throw new BadRequestException('Дубликаты фото недопустимы');
    }
    const files = await this.files.find({ where: { id: In(photoFileIds) } });
    if (files.length !== photoFileIds.length) {
      throw new BadRequestException('Один из файлов фото не найден');
    }
    for (const f of files) {
      if (!f.inStorage) {
        throw new BadRequestException(`Файл #${f.id} ещё не загружен в хранилище`);
      }
      if (ownerId != null && f.userId != null && f.userId !== ownerId) {
        throw new ForbiddenException(`Файл #${f.id} принадлежит другому пользователю`);
      }
      const mime = (f.contentType ?? '').toLowerCase();
      if (!PHOTO_MIME_TYPES.has(mime)) {
        throw new BadRequestException(`Недопустимый формат фото #${f.id}: ${f.contentType ?? 'unknown'} (только jpg/png/webp)`);
      }
    }
  }

  private async replacePhotos(instanceId: number, photoFileIds: number[]): Promise<void> {
    await this.photos.delete({ instanceId });
    await this.photos.insert(photoFileIds.map((fileId, sort) => ({ instanceId, fileId, sort })));
  }

  /** Сохранение с маппингом ошибок БД: unique (гонка после проверки) → 409, битый FK → 400. */
  private async saveInstance(entity: CollectionInstanceEntity): Promise<CollectionInstanceEntity> {
    try {
      return await this.instances.save(entity);
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === '23505') throw new ConflictException('Нарушение уникальности: запись уже существует');
      if (code === '23503') throw new BadRequestException('Связанная запись отсутствует или используется');
      throw e;
    }
  }
}