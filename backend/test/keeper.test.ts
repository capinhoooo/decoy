import { describe, expect, test } from 'bun:test';
import { decodeHealth, fell, grew, type Health } from '../src/lib/stellar/tripwire.ts';
import { planKeeper, type PoolReading } from '../src/workers/keeper.ts';
import { DECOY, PROD, contractId } from './helpers.ts';

/** The demo AMM's decoy_health(): (ra*rb, S^2). */
const amm = (ra: number, rb: number, s: number): Health => [BigInt(ra) * BigInt(rb), BigInt(s) ** 2n];

describe('value per share math (mirrors pool_core::fell)', () => {
  test('a fee-earning swap grows, a drain falls', () => {
    const ck = amm(1000, 2000, 1414);
    expect(grew(amm(1001, 1999, 1414), ck)).toBe(true);
    expect(fell(amm(1001, 1999, 1414), ck)).toBe(false);
    expect(fell(amm(500, 1000, 1414), ck)).toBe(true);
    expect(grew(amm(500, 1000, 1414), ck)).toBe(false);
  });

  test('a proportional deposit neither grows nor falls', () => {
    const ck = amm(1000, 2000, 1000);
    expect(grew(amm(2000, 4000, 2000), ck)).toBe(false);
    expect(fell(amm(2000, 4000, 2000), ck)).toBe(false);
  });

  test('empty pools and missing checkpoints never breach', () => {
    expect(fell([0n, 0n], [100n, 100n])).toBe(false);
    expect(fell([1n, 100n], [0n, 0n])).toBe(false);
    expect(grew([100n, 100n], [0n, 0n])).toBe(true);
    expect(grew([0n, 0n], [0n, 0n])).toBe(false);
  });

  test('a drained decoy with shares outstanding reads as fallen', () => {
    expect(fell(amm(0, 0, 14_142_135_623), amm(1000, 2000, 14_142_135_623))).toBe(true);
  });

  test('U256-sized values keep full precision', () => {
    const big = (1n << 250n) + 1n;
    expect(grew([big + 1n, big], [big, big])).toBe(true);
    expect(fell([big, big + 1n], [big, big])).toBe(true);
  });

  test('decodeHealth accepts the (U256, U256) tuple and rejects other shapes', () => {
    expect(decodeHealth([5n, 7n])).toEqual([5n, 7n]);
    expect(() => decodeHealth([1n, 2n, 3n])).toThrow();
  });
});

describe('planKeeper', () => {
  const r = (pool: string, over: Partial<PoolReading> = {}): PoolReading => ({
    pool,
    breached: false,
    health: amm(10, 10, 10),
    checkpoint: amm(10, 10, 10),
    ...over,
  });

  test('does nothing while frozen', () => {
    const frozen = { state: 'frozen' as const, reason: 'claimed' as const, by: DECOY, ledger: 1 };
    expect(planKeeper(frozen, [r(DECOY, { breached: true })])).toEqual([]);
  });

  test('a breach trips once and suppresses pokes', () => {
    const plan = planKeeper({ state: 'armed' }, [
      r(DECOY, { health: amm(20, 20, 10) }),
      r(PROD, { breached: true }),
      r(contractId(4), { breached: true }),
    ]);
    expect(plan).toEqual([{ type: 'trip_breach', pool: PROD }]);
  });

  test('pokes only pools whose value per share rose', () => {
    const plan = planKeeper({ state: 'armed' }, [
      r(DECOY),
      r(PROD, { health: amm(11, 10, 10) }),
      r(contractId(4), { checkpoint: [0n, 0n] }),
    ]);
    expect(plan).toEqual([
      { type: 'poke', pool: PROD },
      { type: 'poke', pool: contractId(4) },
    ]);
  });
});
