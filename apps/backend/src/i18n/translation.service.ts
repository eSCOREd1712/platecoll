import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { CountryEntity } from '../catalog/entities/country.entity';
import { TypeCategoryEntity } from '../catalog/entities/type-category.entity';
import { UserEntity } from '../users/entities/user.entity';
import { TranslationEntity } from './entities/translation.entity';
import { TRANSLATION_PROVIDER, type TranslationProvider } from './translation.provider';

/**
 * Сущности, контент которых переводится (задача 10): названия стран/периодов/
 * категорий и описания типов + строки интерфейса ('ui' — переопределения
 * UI-словарей, Бэклог №1). Белый список — для валидации GET/PUT и enqueue.
 */
export const TRANSLATABLE_ENTITIES = [
  'country',
  'period',
  'plate_type',
  'type_category',
  'user',
  'ui',
] as const;
export type TranslatableEntity = (typeof TRANSLATABLE_ENTITIES)[number];

/**
 * Белый список полей сущностей — единый источник истины для enqueue
 * (scheduleTranslate) и ручных правок (setManual/PUT /api/i18n/content):
 * пара вне списка → запись отклоняется (BadRequest → 400).
 *
 * 'ui' намеренно пуст: поля НЕ привязаны к сущностям каталога — field это
 * dotted-ключ словаря, валидируется паттерном UI_KEY_PATTERN (≤100 симв.),
 * а автоперевод для 'ui' не ставится никогда (пустой список → skip).
 */
export const TRANSLATABLE_FIELDS: Record<TranslatableEntity, readonly string[]> = {
  country: ['name'],
  period: ['title'],
  plate_type: ['description'],
  type_category: ['name'],
  // «О себе» (public profile): пользовательский текст переводится в EN вместе
  // с контентом каталога (28.12, скриншот: EN-интерфейс показывал RU-текст).
  // В очередь ставится при сохранении профиля (UsersService.update).
  user: ['about'],
  ui: [],
};

/** Ключ переопределения UI-строки: dotted-ключ словаря (латиница/цифры/./_), ≤100 симв. */
const UI_KEY_PATTERN = /^[a-zA-Z0-9_.]{1,100}$/;
/** Максимальная длина значения переопределения UI-строки. */
const UI_VALUE_MAX = 500;
/** Фиксированный entityId строк 'ui' (смысла не имеет; уникальность = ключ+lang). */
const UI_ENTITY_ID = 0;

/** Элемент очереди автоперевода (ключ дедупликации: entity:entityId:field). */
interface QueueItem {
  entity: TranslatableEntity;
  entityId: number;
  field: string;
  value: string;
}

/** Ограничение IN-списка при пакетном чтении (зеркалит BULK_BATCH_LIMIT задачи 20). */
export const CONTENT_IDS_LIMIT = 500;

/**
 * Переводы контента справочника (задача 10, architecture §5.4).
 *
 * - Автоперевод ru→en: фоновая очередь через setImmediate (паттерн RarityService
 *   задачи 09) — дедупликация внутри тика event loop, ошибки логируются и НЕ
 *   блокируют вызывающий код (импорт/CRUD не ждут перевод).
 * - Приоритет manual: строка source='manual' (правка админа через PUT
 *   /api/i18n/content) автопереводом НЕ перетирается; auto перезаписывается
 *   только ручной правкой.
 * - Провайдер disabled (нет LIBRETRANSLATE_URL) → очередь пропускается с логом.
 *
 * shortcut: триггеры — только СОЗДАНИЕ записей (import-apply + admin CRUD);
 * повторный автоперевод при Update сущности не ставится — ручная правка
 * контента идёт через PUT /api/i18n/content; расширить при необходимости.
 */
@Injectable()
export class TranslationService implements OnModuleInit {
  private readonly logger = new Logger(TranslationService.name);
  /** Очередь переводов на прогон (дедупликация по ключу внутри тика event loop). */
  private pending = new Map<string, QueueItem>();
  private scheduled = false;
  /** «Провайдер отключён» логируем один раз, а не на каждую пачку. */
  private disabledLogged = false;

  constructor(
    @InjectRepository(TranslationEntity)
    private readonly translations: Repository<TranslationEntity>,
    @InjectRepository(CountryEntity)
    private readonly countries: Repository<CountryEntity>,
    @InjectRepository(TypeCategoryEntity)
    private readonly typeCategories: Repository<TypeCategoryEntity>,
    @InjectRepository(UserEntity)
    private readonly users: Repository<UserEntity>,
    @Inject(TRANSLATION_PROVIDER)
    private readonly provider: TranslationProvider,
  ) {}

  /**
   * Постановка поля в очередь фонового автоперевода (fire-and-forget):
   * пустое значение / неверный id / неизвестная сущность → тихий пропуск.
   * Вызывается из import-apply и catalog-admin при создании записей.
   */
  scheduleTranslate(
    entity: string,
    entityId: number,
    field: string,
    value: string | null | undefined,
  ): void {
    if (!Number.isInteger(entityId) || entityId <= 0) return;
    // Сущность И пара entity→field проверяются одним белым списком TRANSLATABLE_FIELDS.
    const allowedFields = TRANSLATABLE_FIELDS[entity as TranslatableEntity];
    if (!allowedFields?.includes(field)) return;
    const trimmed = (value ?? '').trim();
    if (!trimmed) return; // переводить нечего
    const key = `${entity}:${entityId}:${field}`;
    // entity проверен белым списком выше — сужение типов через каст.
    this.pending.set(key, { entity: entity as TranslatableEntity, entityId, field, value: trimmed });
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      const items = [...this.pending.values()];
      this.pending.clear();
      this.scheduled = false;
      void this.translateItems(items).catch((e: unknown) =>
        this.logger.error(`auto-translate queue: ${e instanceof Error ? e.message : String(e)}`),
      );
    });
  }

  /**
   * Дозаливка отсутствующих EN-переводов при старте (28.12): страны, категории
   * типов и «О себе» пользователей без EN-строки. Идемпотентно — после
   * заполнения выборка пуста; провайдер отключён → тихий пропуск (одна строка
   * в лог при старте, как и у очереди). Не блокирует старт приложения.
   */
  async onModuleInit(): Promise<void> {
    void this.backfillMissing().catch((e: unknown) =>
      this.logger.error(`translation backfill: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  private async backfillMissing(): Promise<void> {
    if (!this.provider.enabled) {
      this.disabledLogged = true;
      this.logger.log('Автоперевод отключён (нет OPENROUTER_API_KEY / LIBRETRANSLATE_URL) — бэкфилл пропущен');
      return;
    }
    const enRows = await this.translations.find({ where: { lang: 'en' } });
    const has = new Set(enRows.map((r) => `${r.entity}:${r.entityId}:${r.field}`));
    const items: Array<{ entity: 'country' | 'type_category' | 'user'; entityId: number; field: string; value: string }> = [];
    const [countries, cats, users] = await Promise.all([
      this.countries.find({ select: ['id', 'nameRu'] }),
      this.typeCategories.find({ select: ['id', 'nameRu'] }),
      this.users.find({ where: [{ about: Not(IsNull()) }, { about: '' } as never], select: ['id', 'about'] }),
    ]);
    for (const c of countries) {
      if (c.nameRu && !has.has(`country:${c.id}:name`)) items.push({ entity: 'country', entityId: c.id, field: 'name', value: c.nameRu });
    }
    for (const c of cats) {
      if (c.nameRu && !has.has(`type_category:${c.id}:name`)) items.push({ entity: 'type_category', entityId: c.id, field: 'name', value: c.nameRu });
    }
    for (const u of users) {
      if (u.about && !has.has(`user:${u.id}:about`)) items.push({ entity: 'user', entityId: u.id, field: 'about', value: u.about });
    }
    if (items.length === 0) return;
    this.logger.log(`бэкфилл переводов: ${items.length} строк (страны/категории/about)`);
    // Пачками по 25 — щадяще для провайдера; ошибки внутри translateItems логируются.
    for (let i = 0; i < items.length; i += 25) {
      await this.translateItems(items.slice(i, i + 25));
    }
  }

  /** Прогон очереди: translate(ru→en) по каждому элементу, ошибка — лог и следующий. */
  private async translateItems(items: QueueItem[]): Promise<void> {
    if (items.length === 0) return;
    if (!this.provider.enabled) {
      if (!this.disabledLogged) {
        this.disabledLogged = true;
        this.logger.log(
          'Автоперевод отключён (LIBRETRANSLATE_URL не задан) — очередь пропускается',
        );
      }
      return;
    }
    for (const item of items) {
      try {
        const translated = await this.provider.translate(item.value, 'ru', 'en');
        await this.saveAuto(item.entity, item.entityId, item.field, 'en', translated);
      } catch (e) {
        this.logger.error(
          `translate ${item.entity}#${item.entityId}.${item.field}: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }
  }

  /**
   * Upsert автоперевода: существующая manual-строка НЕ перетирается (приоритет
   * ручной правки, ТЗ задачи 10). Найденная auto-строка обновляется СО своим id
   * (иначе save без id = INSERT и unique-violation по UQ_translation_*).
   * Возвращает true, если запись сохранена.
   */
  async saveAuto(
    entity: TranslatableEntity,
    entityId: number,
    field: string,
    lang: string,
    value: string,
  ): Promise<boolean> {
    const existing = await this.translations.findOne({ where: { entity, entityId, field, lang } });
    if (existing?.source === 'manual') return false;
    if (existing) {
      existing.value = value;
      await this.translations.save(existing);
      return true;
    }
    await this.translations.save(
      this.translations.create({ entity, entityId, field, lang, value, source: 'auto' }),
    );
    return true;
  }

  /**
   * Ручная правка админа (PUT /api/i18n/content): upsert с source='manual'.
   * Пара entity→field вне белого списка TRANSLATABLE_FIELDS → 400.
   * entity='ui' — отдельная ветка (dotted-ключ вместо поля сущности).
   */
  async setManual(input: {
    entity: TranslatableEntity;
    entityId: number;
    field: string;
    lang?: string;
    value: string;
  }): Promise<TranslationEntity | { deleted: true }> {
    if (input.entity === 'ui') {
      return this.setUiOverride(input.field, input.lang || 'en', input.value);
    }
    if (!(TRANSLATABLE_FIELDS[input.entity] ?? []).includes(input.field)) {
      throw new BadRequestException(
        `Поле "${input.field}" не переводится для сущности "${input.entity}"`,
      );
    }
    const lang = input.lang || 'en';
    const existing = await this.translations.findOne({
      where: { entity: input.entity, entityId: input.entityId, field: input.field, lang },
    });
    if (existing) {
      existing.value = input.value;
      existing.source = 'manual';
      return this.translations.save(existing);
    }
    return this.translations.save(
      this.translations.create({
        entity: input.entity,
        entityId: input.entityId,
        field: input.field,
        lang,
        value: input.value,
        source: 'manual',
      }),
    );
  }

  /**
   * Переопределение UI-строки (entity='ui'): upsert source='manual' либо
   * УДАЛЕНИЕ строки при пустом значении («Сбросить» в редакторе — значение
   * возвращается к базовому словарю из репо). entityId фиксирован (UI_ENTITY_ID).
   */
  private async setUiOverride(
    field: string,
    lang: string,
    value: string,
  ): Promise<TranslationEntity | { deleted: true }> {
    if (typeof value !== 'string') {
      throw new BadRequestException('Значение UI-строки должно быть строкой');
    }
    if (!UI_KEY_PATTERN.test(field)) {
      throw new BadRequestException(
        'Некорректный ключ UI-строки: допустимы латиница, цифры, «.» и «_», длина 1–100',
      );
    }
    const trimmed = value.trim();
    if (trimmed.length > UI_VALUE_MAX) {
      throw new BadRequestException(`Значение UI-строки — не более ${UI_VALUE_MAX} символов`);
    }
    const where = { entity: 'ui', entityId: UI_ENTITY_ID, field, lang };
    const existing = await this.translations.findOne({ where });
    if (!trimmed) {
      // Пустое значение → удалить переопределение (если было); идемпотентно.
      if (existing) await this.translations.delete(existing.id);
      return { deleted: true };
    }
    if (existing) {
      existing.value = trimmed;
      existing.source = 'manual';
      return this.translations.save(existing);
    }
    return this.translations.save(
      this.translations.create({ ...where, value: trimmed, source: 'manual' }),
    );
  }

  /**
   * Пакетное чтение для фронта (GET /api/i18n/content): карта
   * «entity:entityId:field» → value. Нет перевода → ключа нет (фронт падает
   * на русский fallback). ids — необязательный фильтр по id сущности.
   * entity='ui' — плоская карта «dotted-ключ» → значение (только переопределения).
   */
  async getContent(
    entity?: string,
    lang = 'en',
    ids?: number[],
  ): Promise<{ lang: string; count: number; translations: Record<string, string> }> {
    if (entity === 'ui') {
      const rows = await this.translations.find({ where: { entity: 'ui', lang } as never });
      const translations: Record<string, string> = {};
      for (const row of rows) translations[row.field] = row.value;
      return { lang, count: rows.length, translations };
    }
    const where: Record<string, unknown> = { lang };
    if (entity) where.entity = entity;
    if (ids && ids.length > 0) where.entityId = In(ids);
    const rows = await this.translations.find({ where: where as never });
    const translations: Record<string, string> = {};
    for (const row of rows) {
      translations[`${row.entity}:${row.entityId}:${row.field}`] = row.value;
    }
    return { lang, count: rows.length, translations };
  }
}