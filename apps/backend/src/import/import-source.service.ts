import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { ImportSourceEntity } from './entities/import-source.entity';
import { extractHost, isIpLiteral } from './safe-fetch';
import { isAbsolute } from 'path';
import { CreateImportSourceDto, UpdateImportSourceDto } from './dto/import-source.dto';

/**
 * Admin-CRUD источников импорта (задача 04 п.1): добавить/отключить референс.
 * Авто-отслеживание изменений источников НЕ ведётся (ТЗ §5.8).
 * Каждая мутация — audit_log (style catalog-admin).
 */
@Injectable()
export class ImportSourceService {
  constructor(
    @InjectRepository(ImportSourceEntity)
    private readonly sources: Repository<ImportSourceEntity>,
    private readonly audit: AuditService,
  ) {}

  list(): Promise<ImportSourceEntity[]> {
    return this.sources.find({ order: { id: 'ASC' } });
  }

  async get(id: number): Promise<ImportSourceEntity> {
    return this.mustFind(id);
  }

  async create(dto: CreateImportSourceDto, actorId: number): Promise<ImportSourceEntity> {
    this.assertUsableUrl(dto.url, dto.adapter);
    try {
      const saved = await this.sources.save(
        this.sources.create({ ...dto, enabled: dto.enabled ?? true }),
      );
      await this.audit.log(actorId, 'create', 'import_source', saved.id, {
        name: saved.name,
        url: saved.url,
        adapter: saved.adapter,
      });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async update(id: number, dto: UpdateImportSourceDto, actorId: number): Promise<ImportSourceEntity> {
    const source = await this.mustFind(id);
    if (dto.url !== undefined) this.assertUsableUrl(dto.url, dto.adapter ?? source.adapter);
    Object.assign(source, dto);
    try {
      const saved = await this.sources.save(source);
      await this.audit.log(actorId, 'update', 'import_source', id, { fields: Object.keys(dto) });
      return saved;
    } catch (e) {
      this.rethrowDbError(e);
    }
  }

  async delete(id: number, actorId: number): Promise<{ deleted: true }> {
    const source = await this.mustFind(id);
    try {
      await this.sources.remove(source);
      await this.audit.log(actorId, 'delete', 'import_source', id, { name: source.name });
      return { deleted: true };
    } catch (e) {
      this.rethrowDbError(e); // есть джобы → FK → 400
    }
  }

  /**
   * SSRF-whitelist: host'ы всех включённых источников (ТЗ §5.1: whitelist
   * доменов из import_sources). Вызывается рантаймом джоб.
   */
  async allowedHosts(): Promise<string[]> {
    const enabled = await this.sources.find({ where: { enabled: true } });
    const hosts = enabled
      .map((s) => extractHost(s.url))
      .filter((h): h is string => h !== null);
    return [...new Set(hosts)];
  }

  /**
   * URL источника: http(s), не IP-литерал, host извлекается.
   * Fixture-адаптер читает фикстуру с диска (HTTP нет) — ему достаточно
   * file:// URL или абсолютного пути.
   */
  private assertUsableUrl(url: string, adapter?: string): void {
    if (adapter === 'fixture') {
      if (!url.startsWith('file://') && !isAbsolute(url)) {
        throw new BadRequestException(
          'URL fixture-источника должен быть file:// URL или абсолютным путём',
        );
      }
      return;
    }
    const host = extractHost(url);
    if (!host) throw new BadRequestException('URL источника некорректен');
    if (isIpLiteral(host)) {
      throw new BadRequestException('URL источника не должен быть IP-литералом');
    }
  }

  private async mustFind(id: number): Promise<ImportSourceEntity> {
    const source = await this.sources.findOne({ where: { id } });
    if (!source) throw new NotFoundException(`Источник #${id} не найден`);
    return source;
  }

  private rethrowDbError(e: unknown): never {
    const code = (e as { code?: string } | null)?.code;
    if (code === '23505') throw new ConflictException('Нарушение уникальности: запись уже существует');
    if (code === '23503') throw new BadRequestException('Связанная запись отсутствует или используется');
    throw e;
  }
}