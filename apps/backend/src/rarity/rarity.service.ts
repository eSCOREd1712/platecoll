import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { CollectionInstanceEntity } from '../collections/entities/collection-instance.entity';

/**
 * Параметры формулы авто-редкости (architecture §5.2); правки — только здесь.
 * owners = число УНИКАЛЬНЫХ пользователей с экземплярами типа в статусе
 * in_collection (та же семантика, что ownersCount витрины catalog.getType).
 */
export const RARITY_CONFIG = {
  /** Максимум шкалы и базовый балл: из него вычитается floor(log2(owners+1)*logStep). */
  scaleMax: 10,
  /** Множитель логарифма владельцев внутри floor(). */
  logStep: 2,
} as const;

const NIGHTLY_HOUR = 3; // ночной full recount в 03:00 по локальному времени слота
const DAY_MS = 24 * 60 * 60 * 1000;

/** Формула: clamp(scaleMax - floor(log2(owners+1)*logStep), 0, scaleMax). 0 владельцев → max. */
export function computeRarity(owners: number): number {
  const raw = RARITY_CONFIG.scaleMax - Math.floor(Math.log2(owners + 1) * RARITY_CONFIG.logStep);
  return Math.min(RARITY_CONFIG.scaleMax, Math.max(0, raw));
}

function msUntilHour(hour: number): number {
  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

interface RecountRow {
  plateTypeId: number;
  rarityManual: boolean;
  /** Текущий rarity типа — расхождение определяется без отдельного SELECT. */
  rarity: number | null;
  owners: number;
}

/**
 * Автопересчёт редкости (задача 09): форма clamp(10 - floor(log2(owners+1)*2), 0, 10).
 *
 * - Триггеры: scheduleRecount(typeId) из collections.service при мутациях экземпляров,
 *   затрагивающих in_collection (состав владельцев) — микро-очередь через setImmediate,
 *   fire-and-forget (HTTP не блокирует); ночной full recount в 03:00.
 * - rarity_manual=true — тип пропускается (ручной балл сохраняется, setRarity задачи 03).
 * - rarity=NULL до первого пересчёта («не оценён», решение 2026-12-26); «0 владельцев → 10»
 *   применяется только при пересчёте.
 *
 * shortcut: без @nestjs/schedule (его нет в зависимостях) — setTimeout до ближайших
 * 03:00 + setInterval(24ч); заменить на Cron при появлении пакета/несколько слотов.
 */
@Injectable()
export class RarityService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RarityService.name);
  /** Очередь Id типов на пересчёт (дедупликация внутри тика event loop). */
  private pending = new Set<number>();
  private scheduled = false;
  private nightlyTimer: NodeJS.Timeout | null = null;
  private nightlyInterval: NodeJS.Timeout | null = null;

  constructor(
    @InjectRepository(PlateTypeEntity)
    private readonly types: Repository<PlateTypeEntity>,
    @InjectRepository(CollectionInstanceEntity)
    private readonly instances: Repository<CollectionInstanceEntity>,
  ) {}

  onModuleInit(): void {
    const runNightly = () => {
      void this.fullRecount().catch((e: unknown) =>
        this.logger.error(`nightly recount: ${e instanceof Error ? e.message : String(e)}`),
      );
    };
    this.nightlyTimer = setTimeout(() => {
      runNightly();
      this.nightlyInterval = setInterval(runNightly, DAY_MS);
    }, msUntilHour(NIGHTLY_HOUR));
  }

  onModuleDestroy(): void {
    if (this.nightlyTimer) clearTimeout(this.nightlyTimer);
    if (this.nightlyInterval) clearInterval(this.nightlyInterval);
    this.nightlyTimer = null;
    this.nightlyInterval = null;
  }

  /** Постановка типа в очередь асинхронного пересчёта; ошибки логируются, запрос не ждут. */
  scheduleRecount(plateTypeId: number): void {
    this.pending.add(plateTypeId);
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      const ids = [...this.pending];
      this.pending.clear();
      this.scheduled = false;
      void this.recountTypes(ids).catch((e: unknown) =>
        this.logger.error(`recount ${ids.join(',')}: ${e instanceof Error ? e.message : String(e)}`),
      );
    });
  }

  /**
   * Ночной полный пересчёт: один агрегирующий запрос по всем типам (включая 0 владельцев).
   * Ошибку пробрасывает наверх — фоновые вызовы (таймер) логируют сами.
   */
  async fullRecount(): Promise<void> {
    const rows = await this.types
      .createQueryBuilder('t')
      .leftJoin(
        CollectionInstanceEntity,
        'ci',
        'ci.plateTypeId = t.id AND ci.status = :status',
        { status: 'in_collection' },
      )
      .select('t.id', 'plateTypeId')
      .addSelect('t.rarity', 'rarity')
      .addSelect('t.rarityManual', 'rarityManual')
      .addSelect('COUNT(DISTINCT ci.userId)', 'owners')
      .groupBy('t.id')
      .addGroupBy('t.rarity')
      .addGroupBy('t.rarityManual')
      .getRawMany<Record<string, unknown>>();
    await this.applyRecounts(
      rows.map((r) => ({
        plateTypeId: Number(r['plateTypeId']),
        rarityManual: Boolean(r['rarityManual']),
        rarity: r['rarity'] == null ? null : Number(r['rarity']),
        owners: Number(r['owners']),
      })),
    );
  }

  /**
   * Пересчёт заданных типов без N+1: типы одним SELECT + счётчики владельцев
   * одним GROUP BY COUNT(DISTINCT user_id); запись — только изменившиеся не-manual.
   */
  async recountTypes(plateTypeIds: number[]): Promise<void> {
    if (!plateTypeIds.length) return;
    const types = await this.types.find({ where: { id: In(plateTypeIds) } });
    if (!types.length) return;
    const counts = await this.instances
      .createQueryBuilder('ci')
      .select('ci.plateTypeId', 'plateTypeId')
      .addSelect('COUNT(DISTINCT ci.userId)', 'owners')
      .where('ci.plateTypeId IN (:...ids)', { ids: plateTypeIds })
      .andWhere('ci.status = :status', { status: 'in_collection' })
      .groupBy('ci.plateTypeId')
      .getRawMany<Record<string, unknown>>();
    const ownersById = new Map(counts.map((r) => [Number(r['plateTypeId']), Number(r['owners'])]));
    await this.applyRecounts(
      types.map((t) => ({
        plateTypeId: t.id,
        rarityManual: t.rarityManual,
        rarity: t.rarity,
        owners: ownersById.get(t.id) ?? 0,
      })),
    );
  }

  /**
   * Применяет баллы: manual пропускается, запись — условным UPDATE только для
   * не-manual типов (защита гонки override×пересчёт: между SELECT и записью
   * setRarity мог включить rarityManual — guard в WHERE не даёт затереть ручной балл).
   */
  private async applyRecounts(rows: RecountRow[]): Promise<void> {
    for (const row of rows) {
      if (row.rarityManual) continue;
      const rarity = computeRarity(row.owners);
      if (row.rarity === rarity) continue;
      await this.types
        .createQueryBuilder()
        .update(PlateTypeEntity)
        .set({ rarity })
        .where('id = :id', { id: row.plateTypeId })
        .andWhere('"rarityManual" = FALSE') // SQLite: FALSE=0; PG: boolean-литерал.
        .execute();
    }
  }
}