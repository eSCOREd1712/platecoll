import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CollectionsService } from '../../src/collections/collections.service';
import { CreateInstanceDto, UpdateInstanceDto } from '../../src/collections/dto/instance.dto';
import type { AuditService } from '../../src/audit/audit.service';
import type { RarityService } from '../../src/rarity/rarity.service';
import type { CollectionInstanceEntity } from '../../src/collections/entities/collection-instance.entity';

/**
 * Unit-тесты collections (задача 05): валидации фото/статуса/цены,
 * уникальность «в коллекции», права владельца. Моки репозиториев, без БД и сети.
 */

type AnyRepo = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function mockQb(opts: { count?: number } = {}) {
  const qb: Record<string, unknown> = {};
  for (const m of ['where', 'andWhere', 'orderBy']) qb[m] = () => qb;
  qb.getCount = async () => opts.count ?? 0;
  return qb;
}

function mockRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return {
    findOne: vi.fn(async () => null),
    find: vi.fn(async () => []),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(async (x: unknown) => ({ id: 1, ...(x as object) })),
    remove: vi.fn(async () => undefined),
    delete: vi.fn(async () => ({ affected: 1 })),
    insert: vi.fn(async () => undefined),
    createQueryBuilder: vi.fn(() => mockQb({})),
    // manager — для loadTypeInfos в getCollection (задача 12): по умолчанию пусто.
    manager: { find: vi.fn(async () => []) },
    ...overrides,
  };
}

const JPG_FILE = { id: 11, contentType: 'image/jpeg', inStorage: true };
const WEBP_FILE = { id: 12, contentType: 'image/webp', inStorage: true };

const ALL_FILES = [JPG_FILE, WEBP_FILE];

/** Мокаем FileEntity.find с In()-условием: возвращаем файлы по запрошенным id. */
function filesRepo(overrides: Record<string, unknown> = {}): AnyRepo {
  return mockRepo({
    find: vi.fn(async ({ where }: { where: { id: { _value: number[] } } }) =>
      ALL_FILES.filter((f) => where.id._value.includes(f.id)),
    ),
    ...overrides,
  });
}

function makeService(o: {
  instances?: AnyRepo;
  photos?: AnyRepo;
  files?: AnyRepo;
  audit?: { log: ReturnType<typeof vi.fn> };
  rarity?: { scheduleRecount: ReturnType<typeof vi.fn> };
} = {}) {
  const auditLog = o.audit?.log ?? vi.fn(async () => undefined);
  const scheduleRecount = o.rarity?.scheduleRecount ?? vi.fn();
  const svc = new CollectionsService(
    o.instances ?? mockRepo(),
    o.photos ?? mockRepo(),
    o.files ?? filesRepo(),
    { log: auditLog } as unknown as AuditService,
    { scheduleRecount } as unknown as RarityService,
  );
  return { svc, auditLog, scheduleRecount };
}

function baseCreateDto(over: Partial<CreateInstanceDto> = {}): CreateInstanceDto {
  return { plateTypeId: 5, number: 'А123ВС 77', photoFileIds: [11], ...over };
}

describe('CollectionsService.create', () => {
  it('happy path: 201-экземпляр + фото + аудит; статус по умолчанию in_collection, цена null', async () => {
    const instances = mockRepo({ save: vi.fn(async (x: object) => ({ id: 42, ...x })) });
    const photos = mockRepo();
    const { svc, auditLog } = makeService({ instances, photos });
    const res = await svc.create(baseCreateDto({ status: 'for_sale', priceRub: 1500 }), 7);
    expect(res.id).toBe(42);
    expect(res.photoFileIds).toEqual([11]);
    expect(instances.save).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, status: 'for_sale', priceRub: 1500, number: 'А123ВС 77' }),
    );
    expect(photos.insert).toHaveBeenCalledWith([{ instanceId: 42, fileId: 11, sort: 0 }]);
    expect(auditLog).toHaveBeenCalledWith(7, 'create', 'collection_instance', 42, expect.objectContaining({ status: 'for_sale' }));
  });

  it('0 фото → 400; 3 фото → 400 (сервисный контроль сверх DTO)', async () => {
    const { svc } = makeService();
    await expect(svc.create(baseCreateDto({ photoFileIds: [] }), 7)).rejects.toThrow(BadRequestException);
    await expect(svc.create(baseCreateDto({ photoFileIds: [11, 12, 11] }), 7)).rejects.toThrow(BadRequestException);
  });

  it('файл не найден → 400', async () => {
    const files = filesRepo({ find: vi.fn(async () => [JPG_FILE]) }); // просили [11,12]
    const { svc } = makeService({ files });
    await expect(svc.create(baseCreateDto({ photoFileIds: [11, 12] }), 7)).rejects.toThrow(/не найден/);
  });

  it('недопустимый MIME (gif) или файл не в хранилище → 400', async () => {
    const gif = filesRepo({ find: vi.fn(async () => [{ id: 13, contentType: 'image/gif', inStorage: true }]) });
    const { svc } = makeService({ files: gif });
    await expect(svc.create(baseCreateDto({ photoFileIds: [13] }), 7)).rejects.toThrow(BadRequestException);

    const pending = filesRepo({ find: vi.fn(async () => [{ id: 14, contentType: 'image/png', inStorage: false }]) });
    const svc2 = makeService({ files: pending }).svc;
    await expect(svc2.create(baseCreateDto({ photoFileIds: [14] }), 7)).rejects.toThrow(/не загружен/);
  });

  it('дубликат (plateTypeId, number) среди in_collection → 409', async () => {
    const instances = mockRepo({ createQueryBuilder: vi.fn(() => mockQb({ count: 1 })) });
    const { svc, auditLog } = makeService({ instances });
    await expect(svc.create(baseCreateDto(), 7)).rejects.toThrow(ConflictException);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('статус want не проверяет уникальность и сохраняет цену=null', async () => {
    const instances = mockRepo({
      createQueryBuilder: vi.fn(() => mockQb({ count: 1 })), // если бы проверял — упало бы в 409
      save: vi.fn(async (x: object) => ({ id: 1, ...x })),
    });
    const { svc } = makeService({ instances });
    const res = await svc.create(baseCreateDto({ status: 'want', priceRub: undefined }), 7);
    expect(res.priceRub).toBeNull();
  });

  it('for_sale без цены или с ценой ≤ 0 → 400 (CHECK в БД требует цену > 0)', async () => {
    const { svc } = makeService();
    await expect(svc.create(baseCreateDto({ status: 'for_sale' }), 7)).rejects.toThrow(/обязательна/);
    await expect(svc.create(baseCreateDto({ status: 'for_sale', priceRub: 0 }), 7)).rejects.toThrow(/обязательна/);
  });

  it('price_rub при статусе != for_sale → 400', async () => {
    const { svc } = makeService();
    await expect(svc.create(baseCreateDto({ status: 'want', priceRub: 100 }), 7)).rejects.toThrow(/for_sale/);
    await expect(svc.create(baseCreateDto({ priceRub: 100 }), 7)).rejects.toThrow(/for_sale/);
  });

  it('дубликаты photoFileIds ([11, 11]) → 400 «дубликаты фото недопустимы»', async () => {
    const { svc, auditLog } = makeService();
    await expect(svc.create(baseCreateDto({ photoFileIds: [11, 11] }), 7)).rejects.toThrow(/дубликат/i);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('гонка: unique-индекс отклонил save (23505) → 409', async () => {
    const err = Object.assign(new Error('dup'), { code: '23505' });
    const instances = mockRepo({ save: vi.fn(async () => { throw err; }) });
    const { svc } = makeService({ instances });
    await expect(svc.create(baseCreateDto(), 7)).rejects.toThrow(ConflictException);
  });
});

describe('CollectionsService.update / remove (права)', () => {
  const OWN: CollectionInstanceEntity = {
    id: 9, userId: 7, plateTypeId: 5, number: 'А123ВС 77',
    status: 'for_sale', priceRub: 1500, comment: null,
  } as CollectionInstanceEntity;

  it('чужой экземпляр → 403 (не 404)', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...OWN, userId: 8 })) });
    const { svc } = makeService({ instances });
    await expect(svc.update(9, { status: 'want' }, 7)).rejects.toThrow(ForbiddenException);
    await expect(svc.remove(9, 7)).rejects.toThrow(ForbiddenException);
  });

  it('нет экземпляра → 404', async () => {
    const { svc } = makeService();
    await expect(svc.update(99, {}, 7)).rejects.toThrow(NotFoundException);
  });

  it('владелец меняет номер на занятый in_collection → 409', async () => {
    const instances = mockRepo({
      findOne: vi.fn(async () => ({ ...OWN, status: 'want', priceRub: null })),
      createQueryBuilder: vi.fn(() => mockQb({ count: 1 })),
    });
    const { svc } = makeService({ instances });
    await expect(svc.update(9, { number: 'Б1', status: 'in_collection' }, 7)).rejects.toThrow(ConflictException);
  });

  it('владелец переводит for_sale → want: цена очищается', async () => {
    const instances = mockRepo({
      findOne: vi.fn(async () => ({ ...OWN })),
      save: vi.fn(async (x: object) => x),
    });
    const { svc, auditLog } = makeService({ instances });
    const res = await svc.update(9, { status: 'want' }, 7);
    expect(res.priceRub).toBeNull();
    expect(auditLog).toHaveBeenCalledWith(7, 'update', 'collection_instance', 9, { fields: ['status'] });
  });

  it('цена только у for_sale даже при апдейте', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...OWN })) });
    const { svc } = makeService({ instances });
    await expect(svc.update(9, { status: 'for_exchange', priceRub: 200 }, 7)).rejects.toThrow(/for_sale/);
  });

  it('дубликаты photoFileIds при update → 400, save не вызывался', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...OWN, status: 'want', priceRub: null })), save: vi.fn(async (x: object) => x) });
    const { svc } = makeService({ instances });
    await expect(svc.update(9, { photoFileIds: [11, 11] }, 7)).rejects.toThrow(/дубликат/i);
    expect(instances.save).not.toHaveBeenCalled();
  });

  it('замена фото: невалидные фото → 400 ДО сохранения; поля экземпляра не изменены, save не вызывался', async () => {
    const inst = { ...OWN, status: 'want', priceRub: null } as CollectionInstanceEntity;
    const instances = mockRepo({ findOne: vi.fn(async () => inst), save: vi.fn(async (x: object) => x) });
    const photos = mockRepo();
    // files.find возвращает [] → «один из файлов фото не найден» → BadRequest до save.
    const files = filesRepo({ find: vi.fn(async () => []) });
    const { svc, auditLog } = makeService({ instances, photos, files });
    await expect(svc.update(9, { photoFileIds: [99], comment: 'сломать' }, 7)).rejects.toThrow(BadRequestException);
    expect(instances.save).not.toHaveBeenCalled();
    expect(photos.delete).not.toHaveBeenCalled();
    expect(inst.comment).toBeNull(); // мутация applyUpdate не прошла
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('замена фото: валидирует и пересоздаёт строки', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...OWN, status: 'want', priceRub: null })), save: vi.fn(async (x: object) => x) });
    const photos = mockRepo();
    const { svc } = makeService({ instances, photos });
    const res = await svc.update(9, { photoFileIds: [12, 11] }, 7);
    expect(photos.delete).toHaveBeenCalledWith({ instanceId: 9 });
    expect(photos.insert).toHaveBeenCalledWith([
      { instanceId: 9, fileId: 12, sort: 0 },
      { instanceId: 9, fileId: 11, sort: 1 },
    ]);
    expect(res.photoFileIds).toEqual([12, 11]);
  });

  it('удаление своего: фото zuerst, затем экземпляр + аудит', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...OWN })) });
    const photos = mockRepo();
    const { svc, auditLog } = makeService({ instances, photos });
    expect(await svc.remove(9, 7)).toEqual({ deleted: true });
    expect(photos.delete).toHaveBeenCalledWith({ instanceId: 9 });
    expect(instances.remove).toHaveBeenCalled();
    expect(auditLog).toHaveBeenCalledWith(7, 'delete', 'collection_instance', 9, { number: OWN.number });
  });
});

describe('Пересчёт редкости (задача 09): триггеры из CRUD экземпляров', () => {
  const INST = {
    id: 9, userId: 7, plateTypeId: 5, number: 'А123ВС 77',
    status: 'in_collection', priceRub: null, comment: null,
  } as CollectionInstanceEntity;

  it('create → scheduleRecount(plateTypeId) после успешного сохранения', async () => {
    const instances = mockRepo({ save: vi.fn(async (x: object) => ({ id: 42, ...x })) });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.create(baseCreateDto(), 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('update → scheduleRecount(plateTypeId) (смена статуса меняет владельцев)', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...INST })), save: vi.fn(async (x: object) => x) });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.update(9, { status: 'want' }, 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('remove → scheduleRecount(plateTypeId) после удаления', async () => {
    const instances = mockRepo({ findOne: vi.fn(async () => ({ ...INST })) });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.remove(9, 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('create(status=want) → пересчёт НЕ запускается (состав владельцев in_collection не менялся)', async () => {
    const instances = mockRepo({ save: vi.fn(async (x: object) => ({ id: 42, ...x })) });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.create(baseCreateDto({ status: 'want' }), 7);
    expect(scheduleRecount).not.toHaveBeenCalled();
  });

  it('create(status=in_collection) → scheduleRecount(plateTypeId) триггерит', async () => {
    const instances = mockRepo({ save: vi.fn(async (x: object) => ({ id: 42, ...x })) });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.create(baseCreateDto({ status: 'in_collection' }), 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('update want→in_collection → scheduleRecount(plateTypeId) триггерит', async () => {
    const instances = mockRepo({
      findOne: vi.fn(async () => ({ ...INST, status: 'want' })),
      save: vi.fn(async (x: object) => x),
    });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.update(9, { status: 'in_collection' }, 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('update in_collection→for_sale → scheduleRecount(plateTypeId) триггерит', async () => {
    const instances = mockRepo({
      findOne: vi.fn(async () => ({ ...INST })),
      save: vi.fn(async (x: object) => x),
    });
    const { svc, scheduleRecount } = makeService({ instances });
    await svc.update(9, { status: 'for_sale', priceRub: 100 }, 7);
    expect(scheduleRecount).toHaveBeenCalledWith(5);
  });

  it('ошибка валидации до мутации → пересчёт НЕ запускается', async () => {
    const { svc, scheduleRecount } = makeService();
    await expect(svc.create(baseCreateDto({ photoFileIds: [] }), 7)).rejects.toThrow(BadRequestException);
    expect(scheduleRecount).not.toHaveBeenCalled();
  });
});

describe('DTO валидации (instance.dto.ts)', () => {
  it('пустой number → ошибка @IsNotEmpty (400 через ValidationPipe)', () => {
    const dto = plainToInstance(CreateInstanceDto, { plateTypeId: 5, number: '', photoFileIds: [11] });
    const errors = validateSync(dto);
    expect(errors.some((e) => e.property === 'number')).toBe(true);
  });

  it('валидный номер → ошибок по number нет', () => {
    const dto = plainToInstance(CreateInstanceDto, { plateTypeId: 5, number: 'А123ВС 77', photoFileIds: [11] });
    expect(validateSync(dto).some((e) => e.property === 'number')).toBe(false);
  });

  it('UpdateInstanceDto: пустой number отклоняется; отсутствие поля — ок', () => {
    const empty = plainToInstance(UpdateInstanceDto, { number: '' });
    expect(validateSync(empty).some((e) => e.property === 'number')).toBe(true);
    const absent = plainToInstance(UpdateInstanceDto, { status: 'want' });
    expect(validateSync(absent).some((e) => e.property === 'number')).toBe(false);
  });
});

describe('CollectionsService.getCollection (публичное чтение)', () => {
  it('агрегаты по статусам + список с photoFileIds', async () => {
    const rows = [
      { id: 1, userId: 7, plateTypeId: 5, number: 'А1', status: 'in_collection', priceRub: null, comment: null, createdAt: new Date() },
      { id: 2, userId: 7, plateTypeId: 6, number: 'Б2', status: 'for_sale', priceRub: 100, comment: null, createdAt: new Date() },
      { id: 3, userId: 7, plateTypeId: 6, number: 'В3', status: 'want', priceRub: null, comment: null, createdAt: new Date() },
    ];
    const instances = mockRepo({ find: vi.fn(async () => rows) });
    const photos = mockRepo({
      find: vi.fn(async () => [
        { instanceId: 2, fileId: 11, sort: 0 },
        { instanceId: 2, fileId: 12, sort: 1 },
      ]),
    });
    const { svc } = makeService({ instances, photos });
    const res = await svc.getCollection(7);
    expect(res.counts).toEqual({ in_collection: 1, want: 1, for_exchange: 0, for_sale: 1 });
    expect(res.total).toBe(3);
    expect(res.items[1].photoFileIds).toEqual([11, 12]);
    expect(res.items[0].photoFileIds).toEqual([]);
  });

  it('пустая коллекция → нули, без запроса фото', async () => {
    const photos = mockRepo();
    const { svc } = makeService({ photos });
    const res = await svc.getCollection(404);
    expect(res.total).toBe(0);
    expect(photos.find).not.toHaveBeenCalled();
  });
});