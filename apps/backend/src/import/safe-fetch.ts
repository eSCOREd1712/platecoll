/**
 * SSRF-безопасный HTTP-клиент для импорта (задача 04 п.4; ТЗ §5.1/§12).
 *
 * Проверки (не режутся — это приоритет задачи):
 *   1. протокол только http(s);
 *   2. whitelist доменов из import_sources (enabled) — точное совпадение host;
 *   3. запрет IP-литералов и приватных/резервных сетей (включая DNS-резолв:
 *      имя, резолвящееся в приватный адрес, отклоняется); проверяются ВСЕ
 *      адреса имени (dns.lookup all:true), а не первый;
 *   3a. TOCTOU/DNS-rebinding: проверенные адреса закрепляются за соединением
 *      через undici Agent с connect.lookup, который отдаёт только их — fetch
 *      не может уйти на приватный IP, даже если DNS переключится между
 *      проверкой и запросом;
 *   4. редиректы перепроверяются тем же набором правил (redirect: 'manual');
 *   5. таймаут на запрос, лимит размера тела, проверка content-type;
 *   6. пауза 1–2 с между запросами к одному хосту (rate limiter).
 *
 * Чистые валидаторы (isAllowedTarget/isPrivateIp/isIpLiteral) вынесены
 * отдельно — тестируются без сети.
 */
import { promises as dns } from 'dns';
import type { LookupAddress, LookupOptions } from 'dns';
import { Agent, fetch as undiciFetch } from 'undici';
import type { Response as UndiciResponse } from 'undici';

export interface SafeFetchOptions {
  /** Разрешённые host'ы (lowercase, точное совпадение) — из import_sources. */
  allowedHosts: string[];
  /** Таймаут одного запроса, мс (default 15000). */
  timeoutMs?: number;
  /** Лимит размера тела, байт (default 2 МБ; для фото вызывающий передаёт больше). */
  maxBytes?: number;
  /** Ожидаемый content-type (regexp). */
  contentType?: RegExp;
  /** Максимум редиректов (default 5). */
  maxRedirects?: number;
}

export interface SafeFetchResult {
  body: Buffer;
  contentType: string;
  /** Финальный URL (после редиректов). */
  finalUrl: string;
}

const USER_AGENT = 'platecoll-import/1.0 (+catalog importer)';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Пауза между запросами к одному хосту (ТЗ: 1–2 с). */
const MIN_REQUEST_INTERVAL_MS = 1500;

// ─────────────────────────── чистые валидаторы ───────────────────────────

/** Host из URL или null (битый URL — null). */
export function extractHost(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  } catch {
    return null;
  }
}

/** Явный IP-литерал в hostname (v4 или v6 в скобках) — в импорте запрещён. */
export function isIpLiteral(host: string): boolean {
  const h = host.replace(/^\[(.*)\]$/, '$1');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
  if (h.includes(':')) return true; // v6 всегда в скобках в URL, но проверям на всякий
  return false;
}

/** Приватный/резервный IPv4 или IPv6 (включая IPv4-mapped ::ffff:x.x.x.x). */
export function isPrivateIp(ip: string): boolean {
  const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (mapped) return isPrivateIp(mapped[1]);
  if (ip.includes(':')) {
    const h = ip.toLowerCase();
    if (h === '::' || h === '::1') return true;
    if (/^f[cd]/.test(h)) return true; // fc00::/7 (unique local)
    if (/^fe[89ab]/.test(h)) return true; // fe80::/10 (link-local)
    return false;
  }
  const parts = ip.split('.').map((p) => parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    return true; // не-parseable → считаем опасным
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // this-network/loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 192 && b === 0 && parts[2] === 0) return true; // IETF protocol assignments
  if (a >= 224) return true; // multicast/reserved
  return false;
}

/**
 * Синхронная часть SSRF-проверки: протокол, IP-литералы, локальные имена,
 * whitelist доменов. Возвращает причину отказа или null (URL допустим).
 * DNS-резолв — в safeFetch (асинхронный).
 *
 * NOTE: возврат «строка-причина или null», а не дискриминированный union:
 * в tsconfig проекта strictNullChecks=false, сужение union там не работает.
 */
export function ssrfRejection(rawUrl: string, allowedHosts: string[]): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return 'некорректный URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `протокол ${url.protocol} разрешён только http(s)`;
  }
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (!host) return 'пустой host';
  if (isIpLiteral(host)) {
    return 'IP-литералы в URL запрещены';
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'локальные имена запрещены';
  }
  const allowed = allowedHosts.map((h) => h.toLowerCase());
  if (!allowed.includes(host)) {
    return `host "${host}" не в whitelist источников`;
  }
  return null;
}

// ─────────────────────────── rate limiter ───────────────────────────

const lastRequestAt = new Map<string, number>();

/** Пауза ≥1.5 с между запросами к одному хосту (ТЗ §5.1: 1–2 с). */
export async function throttleHost(host: string): Promise<void> {
  const last = lastRequestAt.get(host) ?? 0;
  const wait = last + MIN_REQUEST_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequestAt.set(host, Date.now());
}

// ─────────────────────────── safeFetch ───────────────────────────

async function readCapped(response: UndiciResponse, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += (value as Uint8Array).byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`тело ответа больше лимита ${maxBytes} байт`);
    }
    chunks.push(Buffer.from(value as Uint8Array));
  }
  return Buffer.concat(chunks);
}

/**
 * undici connect.lookup: отдаёт ТОЛЬКО проверенные (публичные) адреса.
 * Соединение привязано к ним на уровне сокета — даже если DNS переключится
 * на приватный адрес между нашей проверкой и реальным connect (rebinding),
 * fetch физически не сможет туда попасть.
 */
export function pinnedLookup(pinned: string[]) {
  const toAddress = (address: string): LookupAddress => ({
    address,
    family: address.includes(':') ? 6 : 4,
  });
  return (
    _hostname: string,
    options: LookupOptions,
    callback: (err: Error | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    if (options.all) return callback(null, pinned.map(toAddress));
    const first = toAddress(pinned[0]);
    return callback(null, first.address, first.family);
  };
}

/**
 * GET с перепроверкой каждого редиректа, DNS-проверкой на приватные сети,
 * таймаутом, лимитом размера и проверкой content-type.
 */
export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  let current = rawUrl;
  const maxRedirects = opts.maxRedirects ?? 5;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const rejection = ssrfRejection(current, opts.allowedHosts);
    if (rejection) throw new Error(`SSRF guard: ${rejection}`);
    const checkUrl = new URL(current);
    const host = checkUrl.hostname.toLowerCase();

    // DNS: КАЖДЫЙ адрес имени должен быть публичным (иначе — приватный IP
    // в ответе = попытка SSRF, в т.ч. multi-APIV с одним приватным).
    let resolved: LookupAddress[];
    try {
      resolved = await dns.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`SSRF guard: не удалось разрешить ${host}`);
    }
    if (resolved.length === 0) {
      throw new Error(`SSRF guard: ${host} не резолвится`);
    }
    for (const r of resolved) {
      if (isPrivateIp(r.address)) {
        throw new Error(`SSRF guard: ${host} резолвится в приватный адрес ${r.address}`);
      }
    }

    await throttleHost(host);
    // Пин проверенных адресов за соединением (см. pinnedLookup).
    const dispatcher = new Agent({
      connect: { lookup: pinnedLookup(resolved.map((r) => r.address)) },
    });
    const response = await undiciFetch(checkUrl, {
      dispatcher,
      redirect: 'manual', // редиректы обрабатываем вручную — с перепроверкой
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
      headers: { 'user-agent': USER_AGENT },
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`redirect ${response.status} без Location`);
      current = new URL(location, checkUrl).toString();
      continue; // следующий hop пройдёт все проверки заново
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} для ${current}`);
    }
    const contentType = response.headers.get('content-type') ?? '';
    if (opts.contentType && !opts.contentType.test(contentType)) {
      throw new Error(`неожиданный content-type "${contentType}" для ${current}`);
    }
    const body = await readCapped(response, opts.maxBytes ?? 2 * 1024 * 1024);
    return { body, contentType, finalUrl: current };
  }
  throw new Error(`слишком много редиректов (> ${maxRedirects})`);
}