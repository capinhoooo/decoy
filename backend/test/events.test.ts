import { describe, expect, test } from 'bun:test';
import { contract } from '@stellar/stellar-sdk';
import spike from './fixtures/spike-claim-events.json';
import current from './fixtures/tripwire-spec.json';
import live from './fixtures/live-events.json';
import { decodeEvent, rawEventFrom } from '../src/lib/stellar/events.ts';
import { buildFilters, cursorLedger, resumePoint } from '../src/workers/events.ts';
import { contractId } from './helpers.ts';

describe('decodeEvent on real testnet events', () => {
  // Captured from the spike tripwire's claim tx; decoded with that contract's own spec.
  const spec = new contract.Spec(spike.spec);
  const decoded = spike.events.map((e) => decodeEvent(rawEventFrom(e), spike.tripwire, spec));

  test('kinds come from the snake case prefix topic', () => {
    expect(decoded.map((e) => e.kind)).toEqual(['fleet_frozen', 'claimed']);
  });

  test('Claimed carries hunter (topic) and data fields as JSON-safe values', () => {
    const claimed = decoded.find((e) => e.kind === 'claimed')!;
    expect(claimed.data).toEqual({
      event: 'Claimed',
      hunter: 'GCCLRH3X3PNBIUMGXTHTM72IGU6XEAN3PP2SISZFFJBH7YCDMZZENH4U',
      exploit: 'CAJWU7335ECO7OWI6WWL3ESZEMLM5PZVGVWLSECK7I4UTCXAXDPY3OVQ',
      decoy: 'CBE7TAPKFJABED2RB6IAUFZXV2TB75FUZCJH4LJU4YZ7KUMELBEDBMB3',
      bounty: '100000000',
    });
    expect(claimed.txHash).toBe('08442a3e9c0ebc809a33157669f89cb3e6914fa8a739b34ca8d4250cd8362ec5');
    expect(claimed.ledger).toBe(6383667);
    expect(claimed.contract).toBe(spike.tripwire);
    expect(claimed.ts.getTime()).toBeGreaterThan(0);
    expect(() => JSON.stringify(claimed)).not.toThrow();
  });

  test('events from other contracts keep raw topics and value', () => {
    const other = decodeEvent(rawEventFrom(spike.events[1]!), contractId(7), spec);
    expect(other.data).toHaveProperty('topics');
    expect((other.data.topics as unknown[])[0]).toBe('claimed');
  });
});

describe('decodeEvent on the current deployment', () => {
  // Real events of the live tripwire, decoded with the spec built from contracts/ (they match).
  const spec = new contract.Spec(current.spec);
  const decoded = live.events.map((e) => decodeEvent(rawEventFrom(e), live.tripwire, spec));

  test('the committed spec fixture equals the deployed contract spec', () => {
    expect([...current.spec].sort()).toEqual([...live.spec].sort());
  });

  test('every event decodes with its prefix topic as kind', () => {
    // The full lifecycle: deploy, commits, claim + freeze, patch through the Registry gate, rotate.
    expect(decoded.map((e) => e.kind)).toEqual([
      'fleet_deployed',
      'committed',
      'committed',
      'committed',
      'fleet_frozen',
      'claimed',
      'patch_proposed',
      'patch_proposed',
      'patch_applied',
      'decoy_rotated',
    ]);
    for (const e of decoded) expect(e.data.event).toBeString();
  });

  test('fleet_frozen and claimed come from one tx and agree on the hunter', () => {
    const frozen = decoded.find((e) => e.kind === 'fleet_frozen')!;
    const claimed = decoded.find((e) => e.kind === 'claimed')!;
    expect(frozen.txHash).toBe(claimed.txHash);
    expect(frozen.data.reason).toEqual({ tag: 'Claimed', values: [claimed.data.hunter] });
    expect(frozen.data.frozen_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(claimed.data.bounty).toMatch(/^[0-9]+$/);
  });

  test('decoy_rotated replaces the drained decoy named by claimed', () => {
    const claimed = decoded.find((e) => e.kind === 'claimed')!;
    const rotated = decoded.find((e) => e.kind === 'decoy_rotated')!;
    expect(rotated.data.old).toBe(claimed.data.decoy);
    expect(rotated.data.new).not.toBe(rotated.data.old);
    const deployed = decoded.find((e) => e.kind === 'fleet_deployed')!;
    expect(deployed.data.pools as string[]).toContain(claimed.data.decoy as string);
  });
});

describe('current tripwire spec', () => {
  const spec = new contract.Spec(current.spec);
  test.each([
    'FleetDeployed',
    'DecoyRotated',
    'Committed',
    'Claimed',
    'FleetFrozen',
    'PatchProposed',
    'PatchCancelled',
    'PatchApplied',
    'OwnershipTransfer',
    'OwnershipTransferCompleted',
  ])('declares %s so the indexer can decode it', (name) => {
    expect(spec.eventTopicFilter(name).length).toBeGreaterThan(0);
  });
});

describe('getEvents limits', () => {
  test('contract ids are chunked by 5 per filter', () => {
    const ids = Array.from({ length: 17 }, (_, i) => contractId(i + 1));
    const filters = buildFilters(ids);
    expect(filters.map((f) => f.contractIds!.length)).toEqual([5, 5, 5, 2]);
    expect(filters.flatMap((f) => f.contractIds)).toEqual(ids);
  });

  test('cursor ledger comes from the TOID (values observed on testnet)', () => {
    expect(cursorLedger('0026954853972443135-4294967295')).toBe(6275915);
    expect(cursorLedger(spike.events[1]!.id)).toBe(6383667);
    expect(() => cursorLedger('garbage')).toThrow();
  });

  test('resumes from a cursor still inside retention', () => {
    expect(resumePoint({ value: 'c1', ledger: 500 }, 400, 100)).toEqual({ cursor: 'c1' });
  });

  test('falls back to the deploy ledger when there is no cursor', () => {
    expect(resumePoint(null, 400, 450)).toEqual({ startLedger: 450, gap: false });
  });

  test('flags a gap when the cursor or deploy ledger fell out of retention', () => {
    expect(resumePoint({ value: 'old', ledger: 100 }, 400, 50)).toEqual({ startLedger: 400, gap: true });
    expect(resumePoint(null, 400, 50)).toEqual({ startLedger: 400, gap: true });
    expect(resumePoint(null, 400, null)).toEqual({ startLedger: 400, gap: false });
  });
});
