import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * Настройка приложения (key-value, json): курс валюты
 * (rate_usd_manual, rate_eur_manual, rate_margin_percent) и прочие параметры,
 * меняемые в админке без перезапуска.
 */
@Entity('app_setting')
export class AppSettingEntity {
  @PrimaryColumn({ type: 'varchar', length: 128 })
  key: string;

  @Column({ type: 'simple-json' })
  value: unknown;

  /** user.id — кто менял;null — значение по умолчанию из seed. */
  @Column({ type: 'integer', nullable: true })
  updatedBy: number | null;

  @UpdateDateColumn()
  updatedAt: Date;
}