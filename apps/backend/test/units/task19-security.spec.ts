import { describe, expect, it, vi, afterAll, afterEach } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ArgumentsHost, ExecutionContext } from '@nestjs/common';
import { S3Client } from '@aws-sdk/client-s3';
import { FileService } from '../../src/files/file.service';
import type { S3Config } from '../../src/files/s3.config';
import { MulterLimitFilter } from '../../src/files/multer-error.filter';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  isAllowedUploadMime,
  resolveStreamDisposition,
  UPLOAD_MAX_FILE_SIZE_BYTES,
} from '../../src/files/file.utils';
import {
  buildHelmetOptions,
  PERMISSIONS_POLICY_HEADER,
  permissionsPolicyMiddleware,
} from '../../src/security-headers';
import { RegisterDto } from '../../src/auth/dto/register.dto';
import { ChangePasswordDto } from '../../src/auth/dto/change-password.dto';
import { CreateUserDto } from '../../src/users/dto/create-user.dto';
import { UpdateUserDto } from '../../src/users/dto/update-user.dto';
import { PresignedUploadRequestDto } from '../../src/files/dto/presigned-upload-request.dto';
import { UsersService } from '../../src/users/users.service';
import { RequestThrottleService, ThrottleGuard, ThrottleIpOnly } from '../../src/auth/throttle';
import { assertJwtSecretPolicy } from '../../src/env';

/** Единый офлайн-мок S3.send на весь спек: резолв «{}» для любой команды. */
const s3SendSpy = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
afterAll(() => s3SendSpy.mockRestore());

/**
 * Unit-тесты безопасности задачи 19 (app-уровень, находки ponytail-аудита
 * 2026-12-27): гонка регистрации 23505→409 (S2), владение файлами для
 * DELETE/update-meta (M1/S9), MIME-whitelist и лимит загрузки (M3/S1),
 * CSP-конфиг helmet (§2), маппинг ошибок multer в 400, граница пароля
 * 72 символа, IP-бакет login (§4) и prod-policy JWT_SECRET (M2).
 * Моки репозиториев/S3, без БД и сети.
 */

// ── S2: гонка регистрации (UNIQUE-констрейнт → 409, а не 500) ─────────

function makeUsersRepo(saveImpl: () => Promise<unknown>) {
  return {
    // pre-check уникальности: обоих параллельных регистрантов «пустило»
    findOne: vi.fn(async () => null),
    create: vi.fn((x: unknown) => x),
    save: vi.fn(saveImpl),
  };
}

describe('UsersService.createRegistered — гонка регистрации (задача 19, S2)', () => {
  const input = { login: 'dup@test.local', email: 'dup@test.local', password: 'passw0rd123' };

  it('pg 23505 (duplicate key) на INSERT → ConflictException', async () => {
    const repo = makeUsersRepo(async () => {
      throw Object.assign(new Error('duplicate key value violates unique constraint "UQ_user_email"'), {
        code: '23505',
      });
    });
    const svc = new UsersService(repo as never);
    await expect(svc.createRegistered(input)).rejects.toThrow(ConflictException);
  });

  it('sqlite SQLITE_CONSTRAINT (UNIQUE constraint failed) → ConflictException', async () => {
    const repo = makeUsersRepo(async () => {
      throw new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed: user.email');
    });
    const svc = new UsersService(repo as never);
    await expect(svc.createRegistered(input)).rejects.toThrow(ConflictException);
  });

  it('иная ошибка записи пробрасывается как есть (не маскируется под 409)', async () => {
    const repo = makeUsersRepo(async () => {
      throw new Error('connection lost');
    });
    const svc = new UsersService(repo as never);
    await expect(svc.createRegistered(input)).rejects.toThrow('connection lost');
  });
});

// ── M1/S9: владение файлами (DELETE / update-meta) ────────────────────

const s3Config: S3Config = {
  endpoint: 'http://minio.local:9000',
  publicUrl: '',
  region: 'us-east-1',
  bucket: 'test',
  accessKey: 'key',
  secretKey: 'secret',
  keyPrefix: 'uploads',
  uploadExpires: 600,
  downloadExpires: 86400,
  forcePathStyle: true,
};

function makeFilesSvc(entity: { userId: number | null } | null) {
  const repo = {
    findOne: vi.fn(async () =>
      entity
        ? {
            fileKey: 'uploads/f.png',
            userId: entity.userId,
            size: null,
            contentType: 'image/png',
            originalName: 'f.png',
            inStorage: true,
          }
        : null,
    ),
    save: vi.fn(async (x: unknown) => ({ ...(x as object), id: 7 })),
    create: vi.fn((x: unknown) => x),
    delete: vi.fn(async () => ({ affected: 1 })),
    count: vi.fn(async () => 0),
  };
  return { svc: new FileService(s3Config, repo as never), repo };
}

describe('FileService — владение файлами (задача 19, M1/S9)', () => {
  it('чужой файл: DELETE → 403, S3/БД не трогаются', async () => {
    const { svc, repo } = makeFilesSvc({ userId: 1 });
    s3SendSpy.mockClear();
    await expect(svc.deleteFile('uploads/f.png', { id: 2, role: 'user' })).rejects.toThrow(
      ForbiddenException,
    );
    expect(s3SendSpy).not.toHaveBeenCalled();
    expect(repo.delete).not.toHaveBeenCalled();
  });

  it('владелец удаляет свой файл → успех', async () => {
    const { svc, repo } = makeFilesSvc({ userId: 1 });
    const res = await svc.deleteFile('uploads/f.png', { id: 1, role: 'user' });
    expect(res).toEqual({ deleted: true });
    expect(s3SendSpy).toHaveBeenCalledOnce();
    expect(repo.delete).toHaveBeenCalledWith({ fileKey: 'uploads/f.png' });
  });

  it('admin удаляет чужой файл → успех', async () => {
    const { svc } = makeFilesSvc({ userId: 1 });
    const res = await svc.deleteFile('uploads/f.png', { id: 9, role: 'admin' });
    expect(res).toEqual({ deleted: true });
  });

  it('файл не найден + caller → 404; внутренний вызов без caller — старое поведение', async () => {
    const { svc } = makeFilesSvc(null);
    await expect(svc.deleteFile('uploads/gone.png', { id: 2, role: 'user' })).rejects.toThrow(
      NotFoundException,
    );
    // Без caller (внутренние вызовы) проверка владения не применяется.
    await expect(svc.deleteFile('uploads/gone.png')).resolves.toEqual({ deleted: true });
  });

  it('update-meta: чужой файл → 403 ДО headObject; владелец → мета обновляется', async () => {
    const foreign = makeFilesSvc({ userId: 1 });
    s3SendSpy.mockClear();
    await expect(
      foreign.svc.updateFileMeta('uploads/f.png', { id: 2, role: 'user' }),
    ).rejects.toThrow(ForbiddenException);
    expect(s3SendSpy).not.toHaveBeenCalled();

    const owner = makeFilesSvc({ userId: 1 });
    await owner.svc.updateFileMeta('uploads/f.png', { id: 1, role: 'user' });
    expect(s3SendSpy).toHaveBeenCalledOnce();
    expect(owner.repo.save).toHaveBeenCalledOnce();
  });
});

// ── M3/S1: MIME-whitelist загрузок ────────────────────────────────────

describe('Загрузка — MIME whitelist (задача 19, M3)', () => {
  it('whitelist = jpeg/jpg/png/webp (как PHOTO_MIME_TYPES задачи 03)', () => {
    expect([...ALLOWED_UPLOAD_MIME_TYPES].sort()).toEqual([
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
    ]);
  });

  it('isAllowedUploadMime: фото проходят (в т.ч. регистр), прочее — нет', () => {
    expect(isAllowedUploadMime('image/jpeg')).toBe(true);
    expect(isAllowedUploadMime('IMAGE/PNG')).toBe(true);
    expect(isAllowedUploadMime('image/webp')).toBe(true);
    for (const bad of ['image/gif', 'image/svg+xml', 'application/pdf', 'text/plain', 'application/x-msdownload', '', undefined, null]) {
      expect(isAllowedUploadMime(bad)).toBe(false);
    }
  });

  it('presigned-upload с запрещённым contentType → 400 (обход белого списка закрыт)', async () => {
    const { svc } = makeFilesSvc(null);
    s3SendSpy.mockClear();
    await expect(
      svc.getPresignedUploadUrl(null, {
        contentType: 'application/pdf',
        originalFileName: 'payload.exe',
        size: 1024,
      } as never),
    ).rejects.toThrow(BadRequestException);
    expect(s3SendSpy).not.toHaveBeenCalled();
  });

  it('presigned-upload без contentType → 400 (DTO требует поле, сервис не выдаёт presign)', async () => {
    const { svc } = makeFilesSvc(null);
    s3SendSpy.mockClear();
    await expect(
      svc.getPresignedUploadUrl(null, {
        originalFileName: 'anything.exe',
        size: 1024,
      } as never),
    ).rejects.toThrow(BadRequestException);
    expect(s3SendSpy).not.toHaveBeenCalled();
  });

  it('presigned-upload с image/png проходит валидацию MIME (запрос доходит до выдачи URL)', async () => {
    const { svc, repo } = makeFilesSvc(null);
    const res = await svc.getPresignedUploadUrl(null, {
      contentType: 'image/png',
      originalFileName: 'photo.png',
      size: 2048,
    } as never);
    expect(res.url).toBeTruthy();
    expect(repo.save).toHaveBeenCalledOnce();
    // Заявленный размер попадает в запись БД.
    const saved = repo.save.mock.calls[0][0] as { size: string | null; contentType: string };
    expect(saved.size).toBe('2048');
    expect(saved.contentType).toBe('image/png');
  });

  it('PresignedUploadRequestDto: contentType и size обязательны, размер 1..10 МБ', () => {
    const validate = (body: Record<string, unknown>) =>
      validateSync(plainToInstance(PresignedUploadRequestDto, body));

    // Без contentType → ошибка валидации (400 через ValidationPipe).
    expect(validate({ originalFileName: 'a.png', size: 1024 }).length).toBeGreaterThan(0);
    // Без size → ошибка.
    expect(validate({ contentType: 'image/png' }).length).toBeGreaterThan(0);
    // Size вне диапазона: 0 и 11 МБ → ошибка; граница 10 МБ — ок.
    expect(validate({ contentType: 'image/png', size: 0 }).length).toBeGreaterThan(0);
    expect(
      validate({ contentType: 'image/png', size: UPLOAD_MAX_FILE_SIZE_BYTES + 1 }).length,
    ).toBeGreaterThan(0);
    expect(
      validate({ contentType: 'image/png', size: UPLOAD_MAX_FILE_SIZE_BYTES }),
    ).toHaveLength(0);
    // Валидный запрос — ошибок нет.
    expect(
      validate({ contentType: 'image/png', originalFileName: 'a.png', size: 12345 }),
    ).toHaveLength(0);
  });
});

// ── S1-дубль: attachment для не-image при запрошенном inline ──────────

describe('resolveStreamDisposition — Content-Disposition стрим/presigned (задача 19, S1-дубль)', () => {
  it('image из whitelist остаётся inline', () => {
    expect(resolveStreamDisposition('inline', 'image/png')).toBe('inline');
    expect(resolveStreamDisposition('inline', 'image/jpeg')).toBe('inline');
    expect(resolveStreamDisposition('inline', 'IMAGE/WEBP')).toBe('inline');
  });

  it('не-image MIME (pdf/html/octet-stream/null) → attachment независимо от запрошенного inline', () => {
    expect(resolveStreamDisposition('inline', 'application/pdf')).toBe('attachment');
    expect(resolveStreamDisposition('inline', 'text/html')).toBe('attachment');
    expect(resolveStreamDisposition('inline', 'application/octet-stream')).toBe('attachment');
    expect(resolveStreamDisposition('inline', null)).toBe('attachment');
    expect(resolveStreamDisposition('inline', undefined)).toBe('attachment');
  });

  it('attachment уже при запрошенном attachment — не меняется', () => {
    expect(resolveStreamDisposition('attachment', 'image/png')).toBe('attachment');
    expect(resolveStreamDisposition('attachment', 'application/pdf')).toBe('attachment');
  });
});

// ── §2: CSP/helmet конфиг ─────────────────────────────────────────────

describe('Security-заголовки API — CSP конфиг (задача 19 §2)', () => {
  const savedEnv = {
    S3_PUBLIC_URL: process.env.S3_PUBLIC_URL,
    S3_ENDPOINT: process.env.S3_ENDPOINT,
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function directives(): Record<string, string[]> {
    const opts = buildHelmetOptions();
    return (opts.contentSecurityPolicy as { directives: Record<string, string[]> }).directives;
  }

  it('базовые directive: default/script self, style +unsafe-inline, object/frame-ancestors none', () => {
    const d = directives();
    expect(d.defaultSrc).toEqual(["'self'"]);
    expect(d.scriptSrc).toEqual(["'self'"]);
    expect(d.styleSrc).toContain("'unsafe-inline'"); // inline-стили Nuxt
    expect(d.objectSrc).toEqual(["'none'"]);
    expect(d.frameAncestors).toEqual(["'none'"]);
    expect(d.imgSrc).toContain("'self'");
    expect(d.imgSrc).toContain('data:');
  });

  it('referrer-policy strict-origin-when-cross-origin, X-Frame-Options DENY', () => {
    const opts = buildHelmetOptions();
    expect(opts.referrerPolicy).toMatchObject({ policy: 'strict-origin-when-cross-origin' });
    expect(opts.xFrameOptions).toMatchObject({ action: 'deny' });
  });

  it('CSP base-uri/form-action: base-uri \'none\', form-action \'self\' (фикс дуальной проверки task19)', () => {
    const d = directives();
    expect(d.baseUri).toEqual(["'none'"]);
    expect(d.formAction).toEqual(["'self'"]);
  });

  it('img-src включает origin MinIO из S3_PUBLIC_URL/S3_ENDPOINT (если задан)', () => {
    process.env.S3_PUBLIC_URL = 'http://minio.example.com:9000';
    delete process.env.S3_ENDPOINT;
    expect(directives().imgSrc).toContain('http://minio.example.com:9000');

    process.env.S3_PUBLIC_URL = '';
    process.env.S3_ENDPOINT = 'https://s3.platecoll.ru';
    expect(directives().imgSrc).toContain('https://s3.platecoll.ru');
  });

  it('мусорный/не-http URL в env игнорируется (CSP не ломается)', () => {
    process.env.S3_PUBLIC_URL = 'ftp://не-origin';
    delete process.env.S3_ENDPOINT;
    const img = directives().imgSrc;
    expect(img).toEqual(["'self'", 'data:']);
  });
});

// ── §2: Permissions-Policy (helmet 9 нативно не ставит) ─────────

describe('Permissions-Policy middleware (задача 19 §2)', () => {
  it('минимум camera/microphone/geolocation=() на всех ответах API', () => {
    expect(PERMISSIONS_POLICY_HEADER).toBe('camera=(), microphone=(), geolocation=()');
    const res = { setHeader: vi.fn() };
    const next = vi.fn();
    permissionsPolicyMiddleware({} as never, res as never, next);
    expect(res.setHeader).toHaveBeenCalledWith('Permissions-Policy', PERMISSIONS_POLICY_HEADER);
    expect(next).toHaveBeenCalledOnce();
  });
});

// ── M3: маппинг ошибок multer в 400 ───────────────────────────────────

describe('MulterLimitFilter — ошибки загрузки → 400 (задача 19, M3)', () => {
  function makeHost() {
    const res = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockResolvedValue(undefined),
    };
    const host = { switchToHttp: () => ({ getResponse: () => res }) } as unknown as ArgumentsHost;
    return { res, host };
  }

  const filter = new MulterLimitFilter();

  it('LIMIT_FILE_SIZE → 400 с сообщением про лимит 10 МБ', () => {
    const { res, host } = makeHost();
    filter.catch({ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }, host);
    expect(res.status).toHaveBeenCalledWith(400);
    const body = res.json.mock.calls[0][0] as { message: string };
    expect(body.message).toContain('10 МБ');
  });

  it('LIMIT_UNEXPECTED_FILE (не то поле) → 400', () => {
    const { res, host } = makeHost();
    filter.catch({ name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' }, host);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('HttpException проходит стандартным форматом (401 не теряется)', () => {
    const { res, host } = makeHost();
    filter.catch(new UnauthorizedException('Нет токена'), host);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json.mock.calls[0][0]).toMatchObject({ statusCode: 401, message: 'Нет токена' });
  });

  it('OVERSIZE из FileInterceptor (platform-express → 413 «File too large») → 400', () => {
    const { res, host } = makeHost();
    filter.catch(new PayloadTooLargeException('File too large'), host);
    expect(res.status).toHaveBeenCalledWith(400);
    const body = res.json.mock.calls[0][0] as { message: string };
    expect(body.message).toContain('10 МБ');
  });

  it('другой PayloadTooLarge (не multer) остаётся 413', () => {
    const { res, host } = makeHost();
    filter.catch(new PayloadTooLargeException('payload entity too large'), host);
    expect(res.status).toHaveBeenCalledWith(413);
  });

  it('http-ошибка express/body-parser ({statusCode:413}) проходит как есть (не 500)', () => {
    const { res, host } = makeHost();
    const expressErr = Object.assign(new Error('request entity too large'), {
      statusCode: 413,
      type: 'entity.too.large',
    });
    filter.catch(expressErr, host);
    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json.mock.calls[0][0]).toMatchObject({ statusCode: 413 });
  });

  it('неизвестная ошибка → 500 Internal server error (без утечки деталей)', () => {
    const logSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, host } = makeHost();
    filter.catch(new Error('secret stack details'), host);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0]).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    logSpy.mockRestore();
  });

  it('headersSent → фильтр молчит', () => {
    const { res, host } = makeHost();
    res.headersSent = true;
    filter.catch({ name: 'MulterError', code: 'LIMIT_FILE_SIZE' }, host);
    expect(res.status).not.toHaveBeenCalled();
  });
});

// ── Граница пароля bcrypt: RegisterDto ≤72 ────────────────────────────

describe('RegisterDto — длина пароля (задача 19 §4)', () => {
  const check = (password: string) =>
    validateSync(plainToInstance(RegisterDto, { email: 'a@b.io', password }));

  it('73 символа → ошибка валидации', () => {
    expect(check('x'.repeat(73)).length).toBeGreaterThan(0);
  });

  it('72 символа (граница bcrypt) → ок; минимум 8 сохраняется', () => {
    expect(check('x'.repeat(72))).toHaveLength(0);
    expect(check('x'.repeat(7)).length).toBeGreaterThan(0);
  });
});

// ── Граница пароля bcrypt: change/create/update DTO ≤72 ─────────

describe('ChangePasswordDto / CreateUserDto / UpdateUserDto — пароль ≤72 (задача 19 §4)', () => {
  it('ChangePasswordDto.newPassword: 73 → ошибка; 72 → ок; минимум 4 сохраняется', () => {
    const check = (newPassword: string) =>
      validateSync(
        plainToInstance(ChangePasswordDto, { currentPassword: 'old-pass-123', newPassword }),
      );
    expect(check('x'.repeat(73)).length).toBeGreaterThan(0);
    expect(check('x'.repeat(72))).toHaveLength(0);
    expect(check('abc').length).toBeGreaterThan(0); // MinLength(4)
  });

  it('CreateUserDto.password: 73 → ошибка; 72 → ок', () => {
    // role передаём явно: @IsEnum без @IsOptional падает и на отсутствующем поле (квирк DTO).
    const check = (password: string) =>
      validateSync(
        plainToInstance(CreateUserDto, {
          login: 'u1',
          email: 'u1@t.local',
          password,
          role: 'user',
        }),
      );
    expect(check('x'.repeat(73)).length).toBeGreaterThan(0);
    expect(check('x'.repeat(72))).toHaveLength(0);
  });

  it('UpdateUserDto.password (админ хеширует): 73 → ошибка; поле опционально', () => {
    const check = (password?: string) =>
      validateSync(plainToInstance(UpdateUserDto, password === undefined ? {} : { password }));
    expect(check('x'.repeat(73)).length).toBeGreaterThan(0);
    expect(check('x'.repeat(72))).toHaveLength(0);
    expect(check(undefined)).toHaveLength(0);
  });
});

// ── §4: login — отдельный бакет только по IP ──────────────────────────

describe('ThrottleGuard — @ThrottleIpOnly бакет login (задача 19 §4)', () => {
  afterEach(() => {
    delete process.env.THROTTLE_DISABLED;
  });

  it('5 попыток с РАЗНЫХ логинов с одного IP → 6-й (другой логин) уже 429; другой IP — свой бакет', () => {
    const guard = new ThrottleGuard(new RequestThrottleService());
    const handler = function loginStub(): void {};
    ThrottleIpOnly()(handler);
    const ctxFor = (body: Record<string, unknown>, ip: string): ExecutionContext =>
      ({
        switchToHttp: () => ({ getRequest: () => ({ ip, body }) }),
        getHandler: () => handler,
        getClass: () => class AuthControllerStub {},
      }) as unknown as ExecutionContext;

    for (let i = 0; i < 5; i++) {
      expect(guard.canActivate(ctxFor({ login: `victim${i}@x.io`, password: 'x' }, '1.2.3.4'))).toBe(true);
    }
    // Credential-spray с того же IP упёрся в общий лимит, несмотря на новые логины.
    expect(() => guard.canActivate(ctxFor({ login: 'fresh@x.io', password: 'x' }, '1.2.3.4'))).toThrow(
      HttpException,
    );
    try {
      guard.canActivate(ctxFor({ login: 'fresh@x.io', password: 'x' }, '1.2.3.4'));
    } catch (e) {
      expect((e as HttpException).getStatus()).toBe(429);
    }
    // Другой IP — отдельный счётчик.
    expect(guard.canActivate(ctxFor({ login: 'fresh@x.io', password: 'x' }, '5.6.7.8'))).toBe(true);
  });

  it('маркер THROTTLE_DISABLED по-прежнему отключает проверку', () => {
    process.env.THROTTLE_DISABLED = 'true';
    const guard = new ThrottleGuard(new RequestThrottleService());
    const handler = function loginStub(): void {};
    ThrottleIpOnly()(handler);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ ip: '1.2.3.4', body: {} }) }),
      getHandler: () => handler,
      getClass: () => class AuthControllerStub {},
    } as unknown as ExecutionContext;
    for (let i = 0; i < 10; i++) expect(guard.canActivate(ctx)).toBe(true);
  });
});

// ── M2: prod-policy JWT_SECRET ────────────────────────────────────────

describe('assertJwtSecretPolicy — prod без JWT_SECRET не стартует (задача 19, M2)', () => {
  const savedEnv = { NODE_ENV: process.env.NODE_ENV, JWT_SECRET: process.env.JWT_SECRET };

  afterEach(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    vi.restoreAllMocks();
  });

  it('production без JWT_SECRET → process.exit(1) + понятный лог', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;

    expect(() => assertJwtSecretPolicy()).not.toThrow();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(String(errSpy.mock.calls[0]?.[0] ?? '')).toContain('JWT_SECRET');
  });

  it('production с JWT_SECRET → запускается штатно', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'prod-secret-xyz';
    expect(() => assertJwtSecretPolicy()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('dev/test без JWT_SECRET → только предупреждение, без выхода', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.NODE_ENV = 'development';
    delete process.env.JWT_SECRET;
    expect(() => assertJwtSecretPolicy()).not.toThrow();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(String(warnSpy.mock.calls[0]?.[0] ?? '')).toContain('JWT_SECRET');
  });
});