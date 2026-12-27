import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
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

@Injectable()
export class RequestThrottleService {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastPrune = Date.now();

  /** true — запрос разрешён; false — лимит 5/мин превышен. */
  check(key: string): boolean {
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
    return rec.count <= THROTTLE_LIMIT_PER_MINUTE;
  }
}

@Injectable()
export class ThrottleGuard implements CanActivate {
  constructor(private readonly throttle: RequestThrottleService) {}

  canActivate(context: ExecutionContext): boolean {
    if ((process.env.THROTTLE_DISABLED || '').toLowerCase() === 'true') return true;

    const req = context.switchToHttp().getRequest();
    const route = context.getHandler()?.name ?? 'handler';
    const ip = req?.ip || req?.socket?.remoteAddress || 'unknown';
    const ident = String(req?.body?.email ?? req?.body?.login ?? '');
    if (!this.throttle.check(`${route}:${ip}:${ident.toLowerCase()}`)) {
      // В этой версии @nestjs/common нет TooManyRequestsException — 429 вручную.
      throw new HttpException(
        'Слишком много запросов — попробуйте через минуту',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}