import { describe, expect, test } from 'bun:test';
import type { PrismaClient } from '../src/lib/prisma.ts';
import { createLogger } from '../src/lib/logger.ts';
import { PublicError } from '../src/lib/errors.ts';
import type { Soroban } from '../src/lib/stellar/soroban.ts';
import { StellarChain } from '../src/services/chain.ts';
import { PrismaEventStore } from '../src/services/events-store.ts';
import { loadConfig, isProxyEntry } from '../src/config.ts';
import { FakeDeployments, TRIPWIRE, makeApp } from './helpers.ts';

describe('chain read deadline', () => {
  test('a hanging RPC becomes a 504 after the deadline; the load stays shared', async () => {
    let simulations = 0;
    const hanging = {
      simulate: () => (simulations++, new Promise(() => {})),
      spec: () => new Promise(() => {}),
      latestLedger: () => new Promise(() => {}),
    } as unknown as Soroban;
    const deployments = new FakeDeployments({ tripwireId: TRIPWIRE, deployLedger: 1, source: 'env' });
    const chain = new StellarChain(hanging, deployments, createLogger('silent'), 5_000, 50);
    const err = await chain.status().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublicError);
    expect((err as PublicError).statusCode).toBe(504);
    expect((err as PublicError).code).toBe('RPC_TIMEOUT');
    const before = simulations;
    await chain.status().catch(() => undefined);
    expect(simulations).toBe(before);
  });
});

describe('db ping', () => {
  test('reports down within its cap when the query hangs', async () => {
    const prisma = { $queryRaw: () => new Promise(() => {}) } as unknown as PrismaClient;
    const t0 = Date.now();
    expect(await new PrismaEventStore(prisma).ping(50)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  test('reports down on a query error and up on success', async () => {
    const bad = { $queryRaw: () => Promise.reject(new Error('down')) } as unknown as PrismaClient;
    const good = { $queryRaw: () => Promise.resolve([{ '?column?': 1 }]) } as unknown as PrismaClient;
    expect(await new PrismaEventStore(bad).ping()).toBe(false);
    expect(await new PrismaEventStore(good).ping()).toBe(true);
  });
});

describe('TRUST_PROXY', () => {
  const base = { DATABASE_URL: 'postgresql://d:d@localhost:5433/d' };

  test('defaults to trusting nobody', () => {
    expect(loadConfig(base).trustProxy).toEqual([]);
  });

  test('accepts IPs, CIDRs and proxy-addr names', () => {
    expect(
      loadConfig({ ...base, TRUST_PROXY: '10.0.0.1, 172.16.0.0/12, ::1, fd00::/8, loopback' }).trustProxy,
    ).toEqual(['10.0.0.1', '172.16.0.0/12', '::1', 'fd00::/8', 'loopback']);
  });

  test.each(['true', '*', '10.0.0.0/33', '10.0.0/8', 'fd00::/129', '1.2.3.4/8/9', 'example.com'])(
    'rejects %s',
    (v) => {
      expect(isProxyEntry(v)).toBe(false);
      expect(() => loadConfig({ ...base, TRUST_PROXY: v })).toThrow('TRUST_PROXY');
    },
  );

  test('a spoofed X-Forwarded-For does not change the rate-limit key unless the proxy is trusted', async () => {
    const hit = async (trustProxy: string[]) => {
      const { app } = await makeApp({ config: { rateLimitMax: 1, trustProxy } });
      const codes: number[] = [];
      for (const ip of ['1.1.1.1', '2.2.2.2']) {
        const res = await app.inject({ method: 'GET', url: '/v1/status', headers: { 'x-forwarded-for': ip } });
        codes.push(res.statusCode);
      }
      await app.close();
      return codes;
    };
    expect(await hit([])).toEqual([200, 429]);
    expect(await hit(['127.0.0.1'])).toEqual([200, 200]);
  });
});

describe('CSP', () => {
  test('is exactly the JSON API policy, without helmet defaults', async () => {
    const { app } = await makeApp();
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['content-security-policy']).toBe("default-src 'none';frame-ancestors 'none'");
    await app.close();
  });
});

describe('Workers log redaction', () => {
  test('an Error keeps its message and stack instead of becoming {}', async () => {
    const { censor } = await import('../src/lib/logger.ts');
    const out = censor({ err: new Error('rpc timed out', { cause: new TypeError('fetch failed') }), secret: 'x' }) as {
      err: { type: string; message: string; stack: string; cause: { message: string } };
      secret: string;
    };
    expect(out.err.type).toBe('Error');
    expect(out.err.message).toBe('rpc timed out');
    expect(out.err.stack).toContain('rpc timed out');
    expect(out.err.cause.message).toBe('fetch failed');
    expect(out.secret).toBe('[redacted]');
  });
});

describe('rate-limit key', () => {
  test('a request whose ip is gone gets a key instead of a 500', async () => {
    const { rateLimitKey } = await import('../src/app.ts');
    expect(rateLimitKey({ ip: '203.0.113.7' })).toBe('203.0.113.7');
    expect(rateLimitKey({ ip: 'FE80::1' })).toBe('fe80::1');
    expect(rateLimitKey({ ip: undefined, socket: { remoteAddress: '198.51.100.2' } })).toBe('198.51.100.2');
    expect(rateLimitKey({ ip: undefined, socket: {} })).toBe('unknown');
  });
});
