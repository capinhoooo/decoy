import { describe, expect, test } from 'bun:test';
import { xdr } from '@stellar/stellar-sdk';
import fx from './fixtures/governance-entries.json';
import type { Soroban } from '../src/lib/stellar/soroban.ts';
import {
  GOVERNANCE_EXTEND_BELOW,
  governanceIds,
  governanceTtl,
  shouldExtendGovernance,
} from '../src/lib/stellar/governance-ttl.ts';
import { contractId } from './helpers.ts';

/** getLedgerEntries over the captured testnet entries (ML-DSA verifier instance and code). */
function fakeSoroban(latest: number, ttl: { instance?: number; code?: number } = {}) {
  const parsed = fx.entries.map((e) => ({
    key: e.key,
    val: xdr.LedgerEntryData.fromXDR(e.xdr, 'base64'),
    liveUntilLedgerSeq: e.key === fx.entries[0]!.key ? ttl.instance : ttl.code,
  }));
  return {
    async entries(keys: xdr.LedgerKey[]) {
      const want = new Set(keys.map((k) => k.toXDR('base64')));
      return { entries: parsed.filter((e) => want.has(e.key)), latestLedger: latest };
    },
  } as unknown as Soroban;
}

describe('governanceIds', () => {
  test('reads account, policy and both verifiers, once each', () => {
    const [a, p, v, q] = [contractId(1), contractId(2), contractId(3), contractId(4)];
    const proofs = {
      governance: { account: a, thresholdPolicy: p, verifier: v, mlDsa: { verifier: q } },
    };
    expect(governanceIds(proofs)).toEqual([a, p, v, q]);
    expect(governanceIds({ governance: { account: a, thresholdPolicy: a } })).toEqual([a]);
  });
  test('ignores missing governance and anything that is not a contract strkey', () => {
    expect(governanceIds(null)).toEqual([]);
    expect(governanceIds({ governance: { account: 'GABC', verifier: 7 } })).toEqual([]);
  });
});

describe('governanceTtl', () => {
  test('reports the smallest TTL across the instance and the code it runs', async () => {
    const t = await governanceTtl(fakeSoroban(1_000, { instance: 50_000, code: 9_000 }), [
      fx.contractId,
    ]);
    expect(t.minLedgersLeft).toBe(8_000);
    expect(t.missing).toEqual([]);
    expect(t.keys).toHaveLength(2);
    expect(t.keys[1]!.toXDR('base64')).toBe(fx.entries[1]!.key);
  });
  test('lists an archived instance and never asks for its code', async () => {
    const t = await governanceTtl(fakeSoroban(1_000), [contractId(9)]);
    expect(t.missing).toEqual([`instance ${contractId(9)}`]);
    expect(t.keys).toEqual([]);
    expect(t.minLedgersLeft).toBeNull();
  });
  test('nothing to read without ids', async () => {
    expect(await governanceTtl(fakeSoroban(1), [])).toEqual({
      keys: [],
      minLedgersLeft: null,
      missing: [],
    });
  });
});

describe('shouldExtendGovernance', () => {
  const keys = [xdr.LedgerKey.fromXDR(fx.entries[0]!.key, 'base64')];
  test('extends under seven days, not above', () => {
    expect(
      shouldExtendGovernance({ keys, minLedgersLeft: GOVERNANCE_EXTEND_BELOW - 1, missing: [] }),
    ).toBe(true);
    expect(
      shouldExtendGovernance({ keys, minLedgersLeft: GOVERNANCE_EXTEND_BELOW, missing: [] }),
    ).toBe(false);
  });
  test('extends when no TTL was readable, but never with nothing to extend', () => {
    expect(shouldExtendGovernance({ keys, minLedgersLeft: null, missing: [] })).toBe(true);
    expect(shouldExtendGovernance({ keys: [], minLedgersLeft: 1, missing: ['instance x'] })).toBe(
      false,
    );
  });
});
