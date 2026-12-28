import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { TRUST_PROXY } from '../../src/trust-proxy';

// proxy-addr — тем же модулем Express считает req.ip (транзитивная зависимость
// express внутри @nestjs/platform-express; проверка: require.resolve в рантайме).
// В package.json apps/backend напрямую не заявлен и типов не имеет →
// динамический require. Семантика идентична рантайму: Express компилирует строковый
// `trust proxy` ровно как proxyaddr.compile(value.split(',')), а числовой —
// как (addr, i) => i < n (express/lib/utils.js, compileTrust).
const nodeRequire = createRequire(import.meta.url);
const proxyaddr = nodeRequire('proxy-addr') as ProxyAddrLike;

type TrustFn = (addr: string, depth: number) => boolean;

interface ProxyAddrLike {
  (req: FakeReq, trust: TrustFn): string;
  compile(value: string[]): TrustFn;
}

interface FakeReq {
  headers: Record<string, string>;
  socket: { remoteAddress: string };
}

/** Фейковый запрос в формате, который потребляет forwarded()/proxy-addr:
 *  список = [socket-пир, ...записи XFF справа налево]. */
function fakeReq(xff: string | null, peer: string): FakeReq {
  return {
    headers: xff ? { 'x-forwarded-for': xff } : {},
    socket: { remoteAddress: peer },
  };
}

/** Compile trust-функцию так же, как это делает Express app.set('trust proxy', …). */
function trustFrom(value: string | number): TrustFn {
  if (typeof value === 'number') {
    // express compileTrust(number): доверять первым n хопами.
    return (_addr, depth) => depth < value;
  }
  // express compileTrust(string): split(',') → proxyaddr.compile.
  return proxyaddr.compile(value.split(','));
}

/**
 * Unit-тесты политики trust proxy (ponytail-audit 2026-12-28, п.1): за цепочкой
 * nginx-proxy → edge → Nitro → backend req.ip обязан быть РЕАЛЬНЫМ клиентом,
 * иначе per-IP троттлер /auth/login становится общим на весь сайт. Чистый unit:
 * без сети и БД — фейковые req + реально скомпилированная trust-функция.
 */
describe('trust proxy — req.ip за цепочкой прокси (аудит 2026-12-28, п.1)', () => {
  it("TRUST_PROXY='uniquelocal': значение компилируется в trust-функцию", () => {
    expect(TRUST_PROXY).toBe('uniquelocal');
    expect(typeof trustFrom(TRUST_PROXY)).toBe('function');
  });

  it('прод-цепочка [client, 172.x], пир=Nitro-контейнер → req.ip = клиент', () => {
    const trust = trustFrom(TRUST_PROXY);
    // Правая запись XFF — вид пира edge (контейнер nginx-proxy, приватный),
    // левее — реальный клиент, добавленный nginx-proxy ($remote_addr).
    expect(proxyaddr(fakeReq('203.0.113.10, 172.17.0.5', '172.17.0.9'), trust)).toBe(
      '203.0.113.10',
    );
  });

  it('поддельные ЛЕВЫЕ записи XFF клиента игнорируются (защита от обхода брутфорса)', () => {
    const trust = trustFrom(TRUST_PROXY);
    // Клиент прислал свой XFF; nginx-proxy дописал реальный адрес справа от подделки.
    expect(
      proxyaddr(fakeReq('198.18.0.1, 203.0.113.10, 172.17.0.5', '172.17.0.9'), trust),
    ).toBe('203.0.113.10');
  });

  it('прямое подключение (без XFF) → req.ip = socket-пир', () => {
    const trust = trustFrom(TRUST_PROXY);
    expect(proxyaddr(fakeReq(null, '172.17.0.9'), trust)).toBe('172.17.0.9');
  });

  it('regression старого бага: trust=1 (hop-count) давал req.ip = IP контейнера (глобальный троттлер)', () => {
    const trust = trustFrom(1);
    expect(proxyaddr(fakeReq('203.0.113.10, 172.17.0.5', '172.17.0.9'), trust)).toBe(
      '172.17.0.5',
    );
  });

  it('локальный dev (пир loopback не входит в uniquelocal): XFF не смещает req.ip', () => {
    const trust = trustFrom(TRUST_PROXY);
    expect(proxyaddr(fakeReq('203.0.113.10, 172.17.0.5', '127.0.0.1'), trust)).toBe(
      '127.0.0.1',
    );
  });
});