import { MigrationInterface, QueryRunner } from 'typeorm';
// Весь файл — декларативный DDL через queryRunner.query (конвенция TypeORM и каркаса;
// InitSchema/AddFileEntity написаны так же). Построчные подавления ast-grep ниже.

/**
 * Доменная схема platecoll (задача 02): каталог, коллекции, сообщения,
 * обратная связь, i18n, импорт, настройки, аудит + расширение `user`.
 * Диалект-агностик (по образцу InitSchema / AddFileEntity):
 *   - postgres: SERIAL / TIMESTAMP / now() / jsonb / text[]
 *   - sqlite:   AUTOINCREMENT / datetime / CURRENT_TIMESTAMP / TEXT-JSON
 *
 * Замечания по решениям:
 * - PlateType НЕ имеет country_id: страна наследуется через Period
 *   (architecture-review п.4) — отдельный составной FK не требуется,
 *   противоречие «тип одной страны + период другой» невозможно по схеме.
 * - Частичный unique (plateTypeId, number) WHERE status='in_collection':
 *   SQLite поддерживает partial index (>= 3.8.0), поэтому SQL одинаков для
 *   обоих диалектов; дубль-контроль при записи всё равно остаётся за сервисом
 *   (architecture-review п.11).
 */
export class AddDomainSchema1787756000000 implements MigrationInterface {
  name = 'AddDomainSchema1787756000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isSqlite = queryRunner.connection.options.type === 'sqlite';
    // Общие фрагменты типов колонок по диалекту:
    const tsDefault = isSqlite ? 'CURRENT_TIMESTAMP' : 'now()';
    const tsType = isSqlite ? 'datetime' : 'TIMESTAMP';
    const boolDefault = isSqlite ? '(0)' : 'false';
    // json-поля: PG — jsonb, SQLite — TEXT (сериализация simple-json в TypeORM)
    const jsonType = isSqlite ? 'text' : 'jsonb';
    // PK: SQLite объявляет его инлайн в колонке (PRIMARY KEY AUTOINCREMENT),
    // PG — отдельным table-constraint (SERIAL сам по себе PK не создаёт).
    const pk = (constraintName: string): string =>
      isSqlite ? '' : `CONSTRAINT "${constraintName}" PRIMARY KEY ("id"),`;

    // ─── catalog ────────────────────────────────────────────────────────────

    await queryRunner.query(`
      CREATE TABLE "country" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "slug" varchar(128) NOT NULL,
        "nameRu" varchar(256),
        "nameEn" varchar(256),
        "code" varchar(2),
        "flagFileId" integer,
        "sort" integer NOT NULL DEFAULT (0),
        "continent" varchar(16),
        "status" varchar(16) NOT NULL DEFAULT 'current',
        "parentCountryId" integer,
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        "updatedAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_country_id")}
        CONSTRAINT "UQ_country_slug" UNIQUE ("slug"),
        CONSTRAINT "CK_country_status" CHECK ("status" IN ('current', 'former', 'territory')),
        CONSTRAINT "FK_country_parent" FOREIGN KEY ("parentCountryId") REFERENCES "country" ("id"),
        CONSTRAINT "FK_country_flag_file" FOREIGN KEY ("flagFileId") REFERENCES "file" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_country_continent" ON "country" ("continent")`);
    await queryRunner.query(`CREATE INDEX "IDX_country_parent" ON "country" ("parentCountryId")`);

    await queryRunner.query(`
      CREATE TABLE "period" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "countryId" integer NOT NULL,
        "fromYear" integer,
        "toYear" integer,
        "titleRu" varchar(256),
        "titleEn" varchar(256),
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        "updatedAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_period_id")}
        CONSTRAINT "FK_period_country" FOREIGN KEY ("countryId") REFERENCES "country" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_period_country" ON "period" ("countryId")`);

    await queryRunner.query(`
      CREATE TABLE "type_category" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "slug" varchar(128) NOT NULL,
        "nameRu" varchar(256) NOT NULL,
        "nameEn" varchar(256) NOT NULL,
        "isSystem" boolean NOT NULL DEFAULT ${boolDefault},
        ${pk("PK_type_category_id")}
        CONSTRAINT "UQ_type_category_slug" UNIQUE ("slug")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "plate_type" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "periodId" integer NOT NULL,
        "typeCategoryId" integer NOT NULL,
        "form" varchar(16),
        "region" varchar(128),
        "rarity" integer,
        "rarityManual" boolean NOT NULL DEFAULT ${boolDefault},
        "attrsJsonb" ${jsonType},
        "referenceFileId" integer,
        "slug" varchar(191) NOT NULL,
        "sourceRef" varchar(512),
        "importedAt" ${tsType},
        "editedFields" ${isSqlite ? 'text' : 'text array'},
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        "updatedAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_plate_type_id")}
        CONSTRAINT "UQ_plate_type_slug" UNIQUE ("slug"),
        CONSTRAINT "CK_plate_type_form" CHECK ("form" IN ('rect', 'square', 'other')),
        CONSTRAINT "CK_plate_type_rarity" CHECK ("rarity" IS NULL OR ("rarity" BETWEEN 0 AND 10)),
        CONSTRAINT "FK_plate_type_period" FOREIGN KEY ("periodId") REFERENCES "period" ("id"),
        CONSTRAINT "FK_plate_type_category" FOREIGN KEY ("typeCategoryId") REFERENCES "type_category" ("id"),
        CONSTRAINT "FK_plate_type_reference_file" FOREIGN KEY ("referenceFileId") REFERENCES "file" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_plate_type_period" ON "plate_type" ("periodId")`);
    await queryRunner.query(`CREATE INDEX "IDX_plate_type_category" ON "plate_type" ("typeCategoryId")`);

    await queryRunner.query(`
      CREATE TABLE "country_group" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "slug" varchar(128) NOT NULL,
        "name" varchar(256) NOT NULL,
        ${pk("PK_country_group_id")}
        CONSTRAINT "UQ_country_group_slug" UNIQUE ("slug")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "country_group_member" (
        "groupId" integer NOT NULL,
        "countryId" integer NOT NULL,
        CONSTRAINT "PK_country_group_member" PRIMARY KEY ("groupId", "countryId"),
        CONSTRAINT "FK_cgm_group" FOREIGN KEY ("groupId") REFERENCES "country_group" ("id"),
        CONSTRAINT "FK_cgm_country" FOREIGN KEY ("countryId") REFERENCES "country" ("id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "plate_type_attribute_def" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "key" varchar(128) NOT NULL,
        "nameRu" varchar(256) NOT NULL,
        "nameEn" varchar(256) NOT NULL,
        "valueType" varchar(16) NOT NULL,
        "enumValues" ${jsonType},
        "countryGroupId" integer,
        "sort" integer NOT NULL DEFAULT (0),
        ${pk("PK_plate_type_attribute_def_id")}
        CONSTRAINT "UQ_ptad_key" UNIQUE ("key"),
        CONSTRAINT "FK_ptad_country_group" FOREIGN KEY ("countryGroupId") REFERENCES "country_group" ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_ptad_country_group" ON "plate_type_attribute_def" ("countryGroupId")`,
    );

    // ─── collections ────────────────────────────────────────────────────────

    // ast-grep-ignore: no-sql-in-code
    await queryRunner.query(`
      CREATE TABLE "collection_instance" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "userId" integer NOT NULL,
        "plateTypeId" integer NOT NULL,
        "number" varchar(32) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'in_collection',
        "priceRub" numeric(12, 2),
        "comment" text,
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        "updatedAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_collection_instance_id")}
        CONSTRAINT "CK_ci_status" CHECK ("status" IN ('in_collection', 'want', 'for_exchange', 'for_sale')),
        CONSTRAINT "CK_ci_price_only_for_sale" CHECK (("status" = 'for_sale' AND "priceRub" IS NOT NULL) OR ("status" <> 'for_sale' AND "priceRub" IS NULL)),
        CONSTRAINT "CK_ci_price_positive" CHECK ("priceRub" IS NULL OR "priceRub" > 0),
        CONSTRAINT "FK_ci_user" FOREIGN KEY ("userId") REFERENCES "user" ("id"),
        CONSTRAINT "FK_ci_plate_type" FOREIGN KEY ("plateTypeId") REFERENCES "plate_type" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_ci_user" ON "collection_instance" ("userId")`);
    // Частичный unique: уникальность номера среди активных экземпляров одного типа.
    // SQLite поддерживает partial index — один и тот же SQL для обоих диалектов.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_collection_instance_in_collection_number"
      ON "collection_instance" ("plateTypeId", "number")
      WHERE "status" = 'in_collection'
    `);

    await queryRunner.query(`
      CREATE TABLE "instance_photo" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "instanceId" integer NOT NULL,
        "fileId" integer NOT NULL,
        "sort" integer NOT NULL DEFAULT (0),
        ${pk("PK_instance_photo_id")}
        CONSTRAINT "FK_ip_instance" FOREIGN KEY ("instanceId") REFERENCES "collection_instance" ("id"),
        CONSTRAINT "FK_ip_file" FOREIGN KEY ("fileId") REFERENCES "file" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_ip_instance" ON "instance_photo" ("instanceId")`);

    // ─── messages / feedback / auth-extension ──────────────────────────────

    await queryRunner.query(`
      CREATE TABLE "message" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "fromUserId" integer NOT NULL,
        "toUserId" integer NOT NULL,
        "body" varchar(2000) NOT NULL,
        "plateTypeId" integer,
        "instanceId" integer,
        "readAt" ${tsType},
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_message_id")}
        CONSTRAINT "FK_msg_from_user" FOREIGN KEY ("fromUserId") REFERENCES "user" ("id"),
        CONSTRAINT "FK_msg_to_user" FOREIGN KEY ("toUserId") REFERENCES "user" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_msg_to_unread" ON "message" ("toUserId", "readAt")`);

    await queryRunner.query(`
      CREATE TABLE "feedback_message" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "userId" integer NOT NULL,
        "body" varchar(4000) NOT NULL,
        "status" varchar(8) NOT NULL DEFAULT 'new',
        "emailedAt" ${tsType},
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        ${pk("PK_feedback_message_id")}
        CONSTRAINT "CK_fb_status" CHECK ("status" IN ('new', 'done')),
        CONSTRAINT "FK_fb_user" FOREIGN KEY ("userId") REFERENCES "user" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_fb_status" ON "feedback_message" ("status")`);

    await queryRunner.query(`
      CREATE TABLE "email_activation" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "userId" integer NOT NULL,
        "token" varchar(128) NOT NULL,
        "expiresAt" ${tsType} NOT NULL,
        "usedAt" ${tsType},
        ${pk("PK_email_activation_id")}
        CONSTRAINT "UQ_email_activation_token" UNIQUE ("token"),
        CONSTRAINT "FK_ea_user" FOREIGN KEY ("userId") REFERENCES "user" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_ea_user" ON "email_activation" ("userId")`);

    // Расширение user: email (unique, nullable — миграционное поле каркаса),
    // emailVerified, avatarFileId, about. В SQLite ADD COLUMN не принимает
    // UNIQUE — единственный индекс создаём отдельно (несколько NULL допустимы).
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN "email" varchar(320)`);
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN "emailVerified" boolean NOT NULL DEFAULT ${boolDefault}`);
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN "avatarFileId" integer`);
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN "about" text`);
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_user_email" ON "user" ("email")`);

    // ─── i18n / import / settings / audit ──────────────────────────────────

    await queryRunner.query(`
      CREATE TABLE "translation" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "entity" varchar(64) NOT NULL,
        "entityId" integer NOT NULL,
        "field" varchar(64) NOT NULL,
        "lang" varchar(8) NOT NULL,
        "value" text NOT NULL,
        "source" varchar(8) NOT NULL DEFAULT 'auto',
        ${pk("PK_translation_id")}
        CONSTRAINT "CK_tr_source" CHECK ("source" IN ('auto', 'manual'))
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_translation_entity_field_lang"
      ON "translation" ("entity", "entityId", "field", "lang")
    `);

    await queryRunner.query(`
      CREATE TABLE "import_source" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "name" varchar(256) NOT NULL,
        "url" varchar(512) NOT NULL,
        "adapter" varchar(64) NOT NULL,
        "enabled" boolean NOT NULL DEFAULT ${boolDefault},
        "lastCheckAt" ${tsType},
        "lastImportAt" ${tsType},
        "notes" text
        ${isSqlite ? '' : ', CONSTRAINT "PK_import_source_id" PRIMARY KEY ("id")'}
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "import_job" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "sourceId" integer NOT NULL,
        "paramsJsonb" ${jsonType},
        "mode" varchar(8) NOT NULL DEFAULT 'dry_run',
        "status" varchar(8) NOT NULL DEFAULT 'queued',
        "statsJsonb" ${jsonType},
        "createdBy" integer NOT NULL,
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        "finishedAt" ${tsType},
        "heartbeatAt" ${tsType},
        ${pk("PK_import_job_id")}
        CONSTRAINT "CK_ij_mode" CHECK ("mode" IN ('dry_run', 'apply')),
        CONSTRAINT "CK_ij_status" CHECK ("status" IN ('queued', 'running', 'done', 'failed')),
        CONSTRAINT "FK_ij_source" FOREIGN KEY ("sourceId") REFERENCES "import_source" ("id")
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_ij_source" ON "import_job" ("sourceId")`);
    await queryRunner.query(`CREATE INDEX "IDX_ij_status" ON "import_job" ("status")`);

    await queryRunner.query(`
      CREATE TABLE "app_setting" (
        "key" varchar(128) NOT NULL,
        "value" ${jsonType} NOT NULL,
        "updatedBy" integer,
        "updatedAt" ${tsType} NOT NULL DEFAULT ${tsDefault},
        CONSTRAINT "PK_app_setting" PRIMARY KEY ("key")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "audit_log" (
        "id" ${isSqlite ? 'integer PRIMARY KEY AUTOINCREMENT' : 'SERIAL'} NOT NULL,
        "actorId" integer,
        "action" varchar(64) NOT NULL,
        "entity" varchar(64) NOT NULL,
        "entityId" integer,
        "detailsJsonb" ${jsonType},
        "createdAt" ${tsType} NOT NULL DEFAULT ${tsDefault}
        ${isSqlite ? '' : ', CONSTRAINT "PK_audit_log_id" PRIMARY KEY ("id")'}
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_al_actor" ON "audit_log" ("actorId")`);
    await queryRunner.query(`CREATE INDEX "IDX_al_entity" ON "audit_log" ("entity", "entityId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Откат в обратном порядке зависимостей.
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_log"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "app_setting"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "import_job"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "import_source"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "translation"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "email_activation"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "feedback_message"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "message"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "instance_photo"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "collection_instance"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "plate_type_attribute_def"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "country_group_member"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "country_group"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "plate_type"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "type_category"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "period"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "country"`);

    // Откат расширения user. SQLite: DROP COLUMN требует sqlite >= 3.35
    // (bundled в sqlite3 ^5.1.7 — ок); иначе колонки останутся (некритично).
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_user_email"`);
    for (const column of ['email', 'emailVerified', 'avatarFileId', 'about']) {
      try {
        await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "${column}"`);
      } catch {
        // SQLite < 3.35 без поддержки DROP COLUMN — пропускаем.
      }
    }
  }
}