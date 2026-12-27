import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ImportJobEntity } from './entities/import-job.entity';
import { ImportSourceEntity } from './entities/import-source.entity';
import { PlateTypeEntity } from '../catalog/entities/plate-type.entity';
import { ImportJobService } from './import-job.service';
import { ImportSourceService } from './import-source.service';
import { ImportApplyService } from './import-apply.service';
import {
  photoManifestPath,
  resolvePhotoMode,
  writePhotoManifest,
  type PhotoManifestEntry,
} from './photo-manifest';
import { isS3Configured, loadS3ConfigFromEnv } from '../files/s3.config';
import { safeFetch } from './safe-fetch';
import { WorldLicensePlatesAdapter } from './adapters/worldlicenseplates.adapter';
import { WikipediaAdapter } from './adapters/wikipedia.adapter';
import { FixtureAdapter } from './adapters/fixture.adapter';
import { makeAvtonomerAdapter, makeFrancoplaqueAdapter } from './adapters/stub.adapter';
import type { AdapterFetchContext, ImportAdapter } from './adapters/adapter.interface';

/** Интервал опроса очереди queued-джоб, мс. */
const POLL_INTERVAL_MS = 2000;
/** Интервал heartbeat во время выполнения, мс. */
const HEARTBEAT_INTERVAL_MS = 10_000;
const HTML_MAX_BYTES = 4 * 1024 * 1024;
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Рантайм джоб импорта (задача 04 п.2-3, п.6): единственный воркер слота.
 *
 * - при старте: recoverOnStartup() — осиротевшие running → queued;
 * - polling очереди (claimNext — атомарный условный UPDATE);
 * - heartbeat во время выполнения (детект зависших);
 * - dry_run: парсинг + сравнение с БД (read-only), НОЛЬ записей в БД/S3;
 * - apply: запись через ImportApplyService (идемпотентный upsert).
 */
@Injectable()
export class ImportRunnerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ImportRunnerService.name);
  private readonly adapters: Map<string, ImportAdapter>;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private shuttingDown = false;

  constructor(
    private readonly jobs: ImportJobService,
    private readonly sourceService: ImportSourceService,
    private readonly apply: ImportApplyService,
    @InjectRepository(ImportSourceEntity)
    private readonly sources: Repository<ImportSourceEntity>,
    @InjectRepository(PlateTypeEntity)
    private readonly plateTypes: Repository<PlateTypeEntity>,
  ) {
    this.adapters = new Map<string, ImportAdapter>([
      ['worldlicenseplates', new WorldLicensePlatesAdapter()],
      // Задача 21: Wikipedia — кросс-чек стран/систем (API JSON + HTML страницы).
      ['wikipedia', new WikipediaAdapter()],
      ['avtonomer', makeAvtonomerAdapter()],
      ['francoplaque', makeFrancoplaqueAdapter()],
      // Fixture — локальный HTML без HTTP: детерминированная проверка AC-11 (идемпотентность).
      ['fixture', new FixtureAdapter()],
    ]);
  }

  async onApplicationBootstrap(): Promise<void> {
    // Восстановление после рестарта слота: running → queued (п.2 AC).
    await this.jobs.recoverOnStartup();
    this.timer = setInterval(() => {
      void this.poll();
    }, POLL_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async poll(): Promise<void> {
    if (this.busy || this.shuttingDown) return;
    this.busy = true;
    try {
      const job = await this.jobs.claimNext();
      if (job) await this.execute(job);
    } catch (e) {
      this.logger.error(`poll: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.busy = false;
    }
  }

  private async execute(job: ImportJobEntity): Promise<void> {
    const heartbeat = setInterval(() => {
      void this.jobs.heartbeat(job.id).catch(() => undefined);
    }, HEARTBEAT_INTERVAL_MS);
    try {
      const source = await this.sources.findOne({ where: { id: job.sourceId } });
      if (!source) throw new Error(`источник #${job.sourceId} не найден`);
      const stats = await this.runJob(source, job);
      await this.jobs.finish(job.id, 'done', stats);
      // lastCheckAt — любая успешная проверка доступности (ТЗ §5.8 «проверить ресурс»);
      // lastImportAt — только успешный apply.
      await this.sources.update(
        source.id,
        job.mode === 'apply'
          ? { lastCheckAt: new Date(), lastImportAt: new Date() }
          : { lastCheckAt: new Date() },
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.logger.error(`джоба #${job.id} провалена: ${message}`);
      await this.jobs.finish(job.id, 'failed', { error: message });
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async runJob(
    source: ImportSourceEntity,
    job: ImportJobEntity,
  ): Promise<Record<string, unknown>> {
    const adapter = this.adapters.get(source.adapter);
    if (!adapter) {
      throw new Error(`адаптер "${source.adapter}" не реализован`);
    }
    const scope = typeof job.paramsJsonb?.['scope'] === 'string' ? (job.paramsJsonb['scope'] as string) : null;
    const allowedHosts = await this.sourceService.allowedHosts();

    const ctx: AdapterFetchContext = {
      sourceUrl: source.url,
      scope,
      fetchPage: async (url: string) => {
        const res = await safeFetch(url, {
          allowedHosts,
          // JSON — для API-источников (wikipedia list=categorymembers, задача 21).
          contentType: /text\/html|application\/xhtml|application\/json/i,
          maxBytes: HTML_MAX_BYTES,
        });
        return res.body.toString('utf8');
      },
      // dry-run фото не качает и тем более не пишет в S3 — только считает.
      fetchImage:
        job.mode === 'dry_run'
          ? async () => null
          : async (url: string) => {
              try {
                const res = await safeFetch(url, {
                  allowedHosts,
                  contentType: /^image\//,
                  maxBytes: IMAGE_MAX_BYTES,
                });
                return res.body;
              } catch {
                return null; // недоступное фото — в stats, не блокирует джобу
              }
            },
      resolve: (base: string, href: string) => new URL(href, base).toString(),
    };

    const result = await adapter.run(ctx);
    const typesTotal = result.countries.reduce((acc, c) => acc + c.types.length, 0);

    if (job.mode === 'dry_run') {
      // Отчёт без записи: сравнение с БД только на чтение (read-only).
      let newRecords = 0;
      let existingRecords = 0;
      let photosFound = 0;
      for (const country of result.countries) {
        for (const type of country.types) {
          const existing = await this.plateTypes.findOne({
            where: { sourceRef: type.sourceRef },
            select: ['id'],
          });
          if (existing) existingRecords++;
          else newRecords++;
          if (type.photoUrl) photosFound++;
        }
      }
      return {
        mode: 'dry_run',
        pagesFetched: result.pagesFetched,
        countries: result.countries.length,
        typesTotal,
        newRecords,
        existingRecords,
        photosFound,
        errors: result.errors,
        notes: result.notes,
      };
    }

    // Задача 21: режим фото. auto → s3 если S3 сконфигурирован, иначе skip+манифест;
    // явный IMPORT_PHOTO_MODE=skip|s3 перекрывает конфиг. dry-run фото не трогает вовсе.
    const photoMode = resolvePhotoMode(
      process.env.IMPORT_PHOTO_MODE,
      isS3Configured(loadS3ConfigFromEnv()),
    );
    const photoEntries: PhotoManifestEntry[] = [];
    const collectPhoto =
      photoMode === 'skip' ? (entry: PhotoManifestEntry) => void photoEntries.push(entry) : undefined;

    const totals = {
      created: 0,
      updated: 0,
      unchanged: 0,
      photosUploaded: 0,
      photosSkipped: 0,
      errors: [...result.errors],
    };
    for (const country of result.countries) {
      const r = await this.apply.applyCountry(country, ctx.fetchImage, collectPhoto);
      totals.created += r.created;
      totals.updated += r.updated;
      totals.unchanged += r.unchanged;
      totals.photosUploaded += r.photosUploaded;
      totals.photosSkipped += r.photosSkipped;
      totals.errors.push(...r.errors);
    }
    if (collectPhoto) {
      try {
        const manifest = writePhotoManifest(photoManifestPath(), photoEntries);
        this.logger.log(
          `фото-манифест: +${photoEntries.length} записей (всего ${manifest.entries.length}) → ${photoManifestPath()}`,
        );
      } catch (e) {
        // Манифест — справочный артефакт: его потеря не валит уже записанный apply.
        this.logger.error(`фото-манифест не записан: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return {
      mode: 'apply',
      photoMode,
      pagesFetched: result.pagesFetched,
      countries: result.countries.length,
      typesTotal,
      ...totals,
      notes: result.notes,
    };
  }
}