import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';

/**
 * Простой in-memory троттлер для auth-эндпоинтов (задача 07):
 * 5 запросов в минуту на ключ «роут + IP + email/login».
 * @nestjs/throttler в каркасе нет — счётчик свой, без внешних зависимостей;
 * состояние в памяти процесса (для одного слота достаточно; при blue/green
 * лимит действует per-слот — допустимо для защиты от брутфорса).
 *
 * THROTTLE_DISABLED=true полностью отключает проверку — использовать
 * в e2e/локальных прогонов (иначе прогон с множеством логинов упрётся в 5/мин).
 */

export const THROTTLE_LIMIT_PER_MINUTE = 5;
const THROTTLE_WINDOW_MS = 60_000;

/** Ключ метаданных для переопределения лимита маршрута (задача 08). */
export const THROTTLE_LIMIT_METADATA = 'throttleLimit';

/** Лимит на маршрут: @ThrottleLimit(10) — например, POST /api/messages (задача 08).
 *  Без декоратора действует общий лимит 5/мин (задача 07). */
export const ThrottleLimit = (limit: number) => SetMetadata(THROTTLE_LIMIT_METADATA, limit);

/** Ключ метаданных «бакет только по IP» (задача 19). */
export const THROTTLE_IP_ONLY_METADATA = 'throttleIpOnly';

/** Бакет только по IP без email/login из тела: @ThrottleIpOnly() на POST /auth/login.
 *  Защита от credential-spray: перебор разных логинов с одного IP упирается в
 *  общий лимит (5/мин/IP), а не получает по счётчику на каждый логин.
 *  Реальный IP берётся из req.ip (trust proxy за nginx, задача 19 S5). */
export const ThrottleIpOnly = () => SetMetadata(THROTTLE_IP_ONLY_METADATA, true);

@Injectable()
export class RequestThrottleService {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastPrune = Date.now();

  /** true — запрос разрешён; false — лимит превышен (по умолчанию 5/мин). */
  check(key: string, limit: number = THROTTLE_LIMIT_PER_MINUTE): boolean {
    const now = Date.now();
    // Периодическая очистка протухших записей, чтобы карта не росла бесконечно.
    if (now - this.lastPrune > THROTTLE_WINDOW_MS) {
      for (const [k, v] of this.hits) {
        if (now >= v.resetAt) this.hits.delete(k);
      }
      this.lastPrune = now;
    }

    const rec = this.hits.get(key);
    if (!rec || now >= rec.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + THROTTLE_WINDOW_MS });
      return true;
    }
    rec.count += 1;
    return rec.count <= limit;
  }
}

@Injectable()
export class ThrottleGuard implements CanActivate {
  constructor(private readonly throttle: RequestThrottleService) {}

  canActivate(context: ExecutionContext): boolean {
    if ((process.env.THROTTLE_DISABLED || '').toLowerCase() === 'true') return true;

    const req = context.switchToHttp().getRequest();
    // Ключ маршрута — класс+метод: одноимённые create в разных контроллерах
    // (MessagesController и FeedbackController) не должны делить счётчик.
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const ip = req?.ip || req?.socket?.remoteAddress || 'unknown';
    // Идентификатор: для авторизованного запроса — ТОЛЬКО id из JWT (иначе
    // подмена email/login в теле обходила бы лимит новым счётчиком); email/login
    // из тела — только на публичных auth-маршрутах, где req.user нет (задача 07).
    // @ThrottleIpOnly (задача 19): ident игнорируется — бакет чистый по IP.
    const ipOnly = Reflect.getMetadata(THROTTLE_IP_ONLY_METADATA, context.getHandler()) === true;
    const ident = ipOnly
      ? ''
      : req?.user?.id != null
        ? `u:${req.user.id}`
        : String(req?.body?.email ?? req?.body?.login ?? '');
    const limitRaw = Reflect.getMetadata(THROTTLE_LIMIT_METADATA, context.getHandler());
    const limit =
      typeof limitRaw === 'number' && limitRaw > 0 ? limitRaw : THROTTLE_LIMIT_PER_MINUTE;
    if (!this.throttle.check(`${route}:${ip}:${ident.toLowerCase()}`, limit)) {
      // В этой версии @nestjs/common нет TooManyRequestsException — 429 вручную.
      throw new HttpException(
        'Слишком много запросов — попробуйте через минуту',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}