import { describe, expect, test } from 'bun:test';
import { Address } from '@stellar/stellar-sdk';
import { TtlCache } from '../src/lib/cache.ts';
import { toJsonSafe } from '../src/lib/json.ts';
import { POOL_ERRORS, contractCallError } from '../src/lib/stellar/errors.ts';
import { RpcError, isRetryable, withRetry } from '../src/lib/stellar/rpc.ts';
import { TRIPWIRE } from './helpers.ts';

describe('TtlCache', () => {
  test('shares one in-flight load and serves it until the TTL ends', async () => {
    let t = 0;
    let loads = 0;
    const cache = new TtlCache(5_000, () => t);
    const load = async () => ++loads;
    expect(await Promise.all([cache.get('k', load), cache.get('k', load)])).toEqual([1, 1]);
    t = 4_999;
    expect(await cache.get('k', load)).toBe(1);
    t = 5_000;
    expect(await cache.get('k', load)).toBe(2);
  });

  test('does not cache failures', async () => {
    const cache = new TtlCache(5_000);
    await expect(cache.get('k', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await cache.get('k', async () => 'ok')).toBe('ok');
  });

  test('serves a stale value while one background load refreshes it', async () => {
    let t = 0;
    let loads = 0;
    let release: (() => void) | undefined;
    const cache = new TtlCache(5_000, () => t, 1_000, 60_000);
    const load = () =>
      ++loads === 1 ? Promise.resolve(1) : new Promise<number>((r) => (release = () => r(loads)));
    expect(await cache.get('k', load)).toBe(1);
    t = 6_000;
    expect(await Promise.all([cache.get('k', load), cache.get('k', load)])).toEqual([1, 1]);
    expect(loads).toBe(2);
    release?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get('k', load)).toBe(2);
  });

  test('stops serving stale values after the stale window', async () => {
    let t = 0;
    let loads = 0;
    const cache = new TtlCache(5_000, () => t, 1_000, 60_000);
    const load = async () => ++loads;
    await cache.get('k', load);
    t = 65_000;
    expect(await cache.get('k', load)).toBe(2);
  });

  test('a failed refresh keeps the stale value and is retried', async () => {
    let t = 0;
    const cache = new TtlCache(5_000, () => t, 1_000, 60_000);
    await cache.get('k', async () => 'old');
    t = 6_000;
    expect(await cache.get<string>('k', () => Promise.reject(new Error('rpc down')))).toBe('old');
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get('k', async () => 'new')).toBe('old');
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.get('k', async () => 'newer')).toBe('new');
  });

  test('stays bounded under many distinct keys', async () => {
    const cache = new TtlCache(5_000, Date.now, 10);
    for (let i = 0; i < 50; i++) await cache.get(`k${i}`, async () => i);
    expect(cache.size).toBe(10);
  });
});

