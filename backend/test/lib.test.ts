import { describe, expect, test } from 'bun:test';
import { Address } from '@stellar/stellar-sdk';
import { TtlCache, setBackgroundRunner, setInFlightSharing } from '../src/lib/cache.ts';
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

describe('withRetry', () => {
  test('retries transport failures, then succeeds', async () => {
    let n = 0;
    const v = await withRetry(
      async () => {
        if (++n < 3) throw Object.assign(new Error('503'), { response: { status: 503 } });
        return 'ok';
      },
      { baseMs: 1 },
    );
    expect(v).toBe('ok');
    expect(n).toBe(3);
  });

  test('does not retry deterministic JSON-RPC errors', async () => {
    let n = 0;
    await expect(
      withRetry(async () => {
        n++;
        throw { code: -32602, message: 'invalid params' };
      }),
    ).rejects.toBeInstanceOf(RpcError);
    expect(n).toBe(1);
  });

  test('classification', () => {
    expect(isRetryable(Object.assign(new Error(), { response: { status: 429 } }))).toBe(true);
    expect(isRetryable(Object.assign(new Error(), { response: { status: 400 } }))).toBe(false);
    expect(isRetryable(new Error('socket hang up'))).toBe(true);
  });
});

describe('contractCallError', () => {
  test('maps a contract error code to its TripError name', () => {
    const err = contractCallError('trip_breach', 'HostError: Error(Contract, #7)\n\nEvent log...', null);
    expect(err.contractCode).toBe(7);
    expect(err.contractError).toBe('NoBreach');
    expect(err.message).toBe('trip_breach: NoBreach (#7)');
  });

  test('decodes overlapping codes by callee: #2 is NotIdentical on tripwire, Slippage on a pool', () => {
    const host = 'HostError: Error(Contract, #2)';
    expect(contractCallError('claim', host, null).contractError).toBe('NotIdentical');
    expect(contractCallError('swap', host, null, POOL_ERRORS).contractError).toBe('Slippage');
  });

  test('maps OpenZeppelin codes: 1000 EnforcedPause, 2203 TransferExpired', () => {
    expect(contractCallError('swap', 'HostError: Error(Contract, #1000)', null, POOL_ERRORS).message).toBe(
      'swap: EnforcedPause (#1000)',
    );
    expect(contractCallError('accept_ownership', 'HostError: Error(Contract, #2203)', null).contractError).toBe(
      'TransferExpired',
    );
  });

  test('keeps the first line of host errors that are not contract errors', () => {
    const err = contractCallError('claim', 'HostError: Error(Context, InvalidAction)\nmore', null);
    expect(err.contractCode).toBeNull();
    expect(err.message).toBe('claim: HostError: Error(Context, InvalidAction)');
  });
});

describe('toJsonSafe', () => {
  test('keeps a "__proto__" key as data instead of changing the prototype', () => {
    const v = toJsonSafe(new Map([['__proto__', 1n]])) as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(JSON.stringify(v)).toBe('{"__proto__":"1"}');
  });

  test('bigint, bytes, Address and Map become JSON values', () => {
    const v = toJsonSafe({
      n: 2n ** 70n,
      b: new Uint8Array([0xde, 0xad]),
      a: new Address(TRIPWIRE),
      m: new Map([['k', 1n]]),
      u: undefined,
    });
    expect(v).toEqual({ n: '1180591620717411303424', b: 'dead', a: TRIPWIRE, m: { k: '1' }, u: null });
  });
});

describe('TtlCache without in-flight sharing (Cloudflare Workers)', () => {
  const never = () => new Promise<number>(() => {});

  test('a load that never settles for one request does not hang the next', async () => {
    setInFlightSharing(false);
    try {
      const c = new TtlCache(1_000);
      void c.get('k', never);
      const next = await Promise.race([c.get<number>('k', async () => 7), Bun.sleep(200).then(() => 'hung')]);
      expect(next).toBe(7);
    } finally {
      setInFlightSharing(true);
    }
  });

  test('a stale value is refreshed in the caller, and covers a failed refresh', async () => {
    setInFlightSharing(false);
    try {
      let t = 0;
      const c = new TtlCache(10, () => t, 1_000, 100);
      expect(await c.get('k', async () => 1)).toBe(1);
      t = 50;
      expect(await c.get('k', async () => 2)).toBe(2);
      t = 100;
      expect(await c.get<number>('k', async () => Promise.reject(new Error('rpc down')))).toBe(2);
      t = 1_000;
      await expect(c.get('k', async () => Promise.reject(new Error('rpc down')))).rejects.toThrow('rpc down');
    } finally {
      setInFlightSharing(true);
    }
  });
});

describe('TtlCache stale refresh through the request background runner (Workers)', () => {
  test('serves stale at once, refreshes once in the background, then serves the new value', async () => {
    setInFlightSharing(false);
    const ran: Promise<unknown>[] = [];
    setBackgroundRunner((p) => (ran.push(p), true));
    try {
      let t = 0;
      let loads = 0;
      const c = new TtlCache(10, () => t, 1_000, 100);
      expect(await c.get('k', async () => (loads++, 1))).toBe(1);
      t = 50;
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      expect(await c.get('k', async () => (loads++, await gate, 2))).toBe(1);
      expect(await c.get('k', async () => (loads++, 3))).toBe(1);
      expect(ran).toHaveLength(1);
      open();
      await Promise.all(ran);
      expect(loads).toBe(2);
      expect(await c.get('k', async () => (loads++, 4))).toBe(2);
    } finally {
      setBackgroundRunner(null);
      setInFlightSharing(true);
    }
  });

  test('a refresh lost with its request lets another start after 30 s', async () => {
    setInFlightSharing(false);
    const ran: Promise<unknown>[] = [];
    setBackgroundRunner((p) => (ran.push(p), true));
    try {
      let t = 0;
      const c = new TtlCache(10, () => t, 1_000, 120_000);
      await c.get('k', async () => 1);
      t = 50;
      await c.get('k', () => new Promise<number>(() => {}));
      t = 20_000;
      await c.get('k', async () => 9);
      expect(ran).toHaveLength(1);
      t = 40_000;
      expect(await c.get('k', async () => 9)).toBe(1);
      expect(ran).toHaveLength(2);
    } finally {
      setBackgroundRunner(null);
      setInFlightSharing(true);
    }
  });

  test('outside a request the runner declines and the load runs inline', async () => {
    setInFlightSharing(false);
    setBackgroundRunner(() => false);
    try {
      let t = 0;
      const c = new TtlCache(10, () => t, 1_000, 100);
      await c.get('k', async () => 1);
      t = 50;
      expect(await c.get('k', async () => 2)).toBe(2);
    } finally {
      setBackgroundRunner(null);
      setInFlightSharing(true);
    }
  });
});

describe('isRetryable on RPC overload', () => {
  test('a JSON-RPC "preflight queue full" error is retried; other JSON-RPC errors are not', async () => {
    const { isRetryable, RpcError } = await import('../src/lib/stellar/rpc.ts');
    expect(isRetryable({ code: -32603, message: 'preflight queue full; retry later' })).toBe(true);
    expect(isRetryable(new RpcError(-32603, 'preflight queue full; retry later'))).toBe(true);
    expect(isRetryable({ code: -32602, message: 'invalid parameters' })).toBe(false);
    expect(isRetryable(new RpcError(-32600, 'contract not found'))).toBe(false);
  });
});
