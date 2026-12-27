import type { HelmetOptions } from 'helmet';
import type { NextFunction, Request, Response } from 'express';

/**
 * Security-заголовки API (задача 19 §2, CSP из ponytail-аудита 2026-12-27).
 *
 * Ставятся ТОЛЬКО на backend (main.ts). Фронт (Nuxt SSR) заголовки получит
 * в задаче 14/11 (nitro routeRules headers) — здесь см. TODO в nuxt.config.ts.
 *
 * CSP: default-src/script-src 'self'; style-src 'self' 'unsafe-inline' (inline-стили Nuxt);
 * object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self';
 * img-src 'self' data: + origin MinIO из S3_PUBLIC_URL/S3_ENDPOINT (фото по прямым
 * ссылкам, если endpoint публичный). Permissions-Policy — отдельно (helmet 9 его не ставит).
 */
export function buildHelmetOptions(): HelmetOptions {
  const imgSrc: string[] = ["'self'", 'data:'];
  // MinIO-домен (если задан и это http(s)-origin) — иначе CSP режет <img> с фото.
  for (const raw of [process.env.S3_PUBLIC_URL, process.env.S3_ENDPOINT]) {
    const origin = safeOrigin(raw);
    if (origin && !imgSrc.includes(origin)) {
      imgSrc.push(origin);
    }
  }

  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        imgSrc,
      },
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xFrameOptions: { action: 'deny' },
    // HSTS (strictTransportSecurity) helmet ставит по умолчанию; на http локально
    // браузеры его игнорируют, на проде он дублирует edge nginx (задача 14) — ок.
  };
}

/**
 * Минимальный Permissions-Policy (задача 19 §2): камера/микрофон/геолокация
 * запрещены всем контекстам. Helmet 9 нативного middleware нет — ставим вручную.
 */
export const PERMISSIONS_POLICY_HEADER = 'camera=(), microphone=(), geolocation=()';

/** Middleware: Permissions-Policy на всех ответах API. */
export function permissionsPolicyMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY_HEADER);
  next();
}

/** Origin из URL, только для http(s); мусор/пустое → undefined. */
function safeOrigin(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined;
  } catch {
    return undefined;
  }
}