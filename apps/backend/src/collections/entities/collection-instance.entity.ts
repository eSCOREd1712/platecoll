import { Check, Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * Экземпляр номера в коллекции пользователя (ТЗ §5.2).
 * Уникальность «(plate_type_id, number) среди in_collection» обеспечивается
 * частичным unique-индексом UQ_collection_instance_in_collection_number
 * (работает и в PG, и в SQLite — partial index); при добавлении сервисом
 * дубли всё равно нужно проверять до записи (architecture-review п.11).
 */
@Entity('collection_instance')
@Index('UQ_collection_instance_in_collection_number', ['plateTypeId', 'number'], {
  unique: true,
  where: `"status" = 'in_collection'`,
})
@Check(`"status" IN ('in_collection', 'want', 'for_exchange', 'for_sale')`)
export class CollectionInstanceEntity {
  @PrimaryGeneratedColumn()
  id: number;

  /** FK → user.id (владелец). */
  @Index()
  @Column({ type: 'integer' })
  userId: number;

  /** FK → plate_type.id. */
  @Column({ type: 'integer' })
  plateTypeId: number;

  @Column({ type: 'varchar', length: 32 })
  number: string;

  @Column({ type: 'varchar', length: 16, default: 'in_collection' })
  status: 'in_collection' | 'want' | 'for_exchange' | 'for_sale';

  /** Цена ₽ — только для status='for_sale' (CHECK в БД); numeric→string в PG конвертится трансформером. */
  @Column({
    type: 'numeric',
    precision: 12,
    scale: 2,
    nullable: true,
    transformer: { to: (v: number | null) => v, from: (v: string | number | null) => (v == null ? null : Number(v)) },
  })
  priceRub: number | null;

  @Column({ type: 'text', nullable: true })
  comment: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}