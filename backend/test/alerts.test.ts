import { afterEach, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { Address, contract, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import type { FastifyInstance } from 'fastify';
import live from './fixtures/live-events.json';
import spec from './fixtures/tripwire-spec.json';
import { TTL_ALERT_LEDGERS, alertsForEvents, tagChangeAlert, ttlAlert, type AlertInput } from '../src/alerts/rules.ts';
import { AlertSink, SIGNATURE_HEADER, signBody, webhookBody } from '../src/alerts/sink.ts';
import { loadConfig, webhookUrlProblem } from '../src/config.ts';
import { createLogger } from '../src/lib/logger.ts';
import { decodeEvent, rawEventFrom, type DecodedEvent } from '../src/lib/stellar/events.ts';
import type { Soroban } from '../src/lib/stellar/soroban.ts';
import { createEventsIndexer, cursorBefore } from '../src/workers/events.ts';
import { FakeDeployments, FakeEvents, FakeStore, capturingLogger, contractId, makeApp } from './helpers.ts';

const SPEC = new contract.Spec(spec.spec);
const TW = live.tripwire;
const silent = createLogger('silent');
const decoded = live.events.map((e) => decodeEvent(rawEventFrom(e), TW, SPEC));
const NOW = Date.parse('2026-12-23T12:00:00Z');

/** Encodes a tripwire event exactly as #[contractevent] does (prefix topic, map data), then decodes it. */
function encodeEvent(name: string, fields: [string, xdr.ScVal][], ledger = 6_390_000): DecodedEvent {
  const map = xdr.ScVal.scvMap(
    [...fields].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })),
  );
  const id = `${((BigInt(ledger) << 32n) + 4096n).toString().padStart(19, '0')}-0000000000`;
  return decodeEvent(
    { id, contractId: TW, topic: [xdr.ScVal.scvSymbol(name)], value: map, ledger, ledgerClosedAt: new Date(NOW).toISOString(), txHash: 'cd'.repeat(32) },
    TW,
    SPEC,
  );
}

const addr = (a: string) => new Address(a).toScVal();
const OWNER = 'GACWTGJYXWMQ243ZKKOBWCKPZ427WCLMI2NJ563S7NSMBPLUF5VYBRVO';
const NEW_OWNER = 'GBJK3U6EVWA3ALF5DIVJ6UH5MSCLZCSAMGRELI3HGTFS7P54QQRUIBNP';

describe('event rules on the real CB4NGLTP lifecycle', () => {
  const alerts = alertsForEvents(decoded, NOW);

  test('exactly the alerting kinds fire, in chain order', () => {
    expect(alerts.map((a) => [a.monitorId, a.severity, a.data.kind])).toEqual([
      ['Info.1.M.1', 'critical', 'fleet_frozen'],
      ['Tamper.1.M.1', 'high', 'patch_proposed'],
      ['Tamper.1.M.1', 'high', 'patch_proposed'],
      ['Tamper.1.M.2', 'info', 'patch_applied'],
      ['Info.1.M.2', 'info', 'decoy_rotated'],
    ]);
  });

  test('committed, claimed and fleet_deployed do not alert on their own', () => {
    const quiet = decoded.filter((e) => ['committed', 'claimed', 'fleet_deployed'].includes(e.kind));
    expect(quiet.length).toBe(5);
    expect(alertsForEvents(quiet, NOW)).toEqual([]);
  });

  test('patch_proposed carries hash, version, eta and the time left to eta', () => {
    const [p1, p2] = alerts.filter((a) => a.monitorId === 'Tamper.1.M.1');
    const ev = decoded.filter((e) => e.kind === 'patch_proposed');
    expect(p1!.data).toMatchObject({ hash: ev[0]!.data.hash, version: '0.2.0' });
    expect(p2!.data).toMatchObject({ hash: ev[1]!.data.hash, version: '0.2.1' });
    const eta = Number(ev[1]!.data.eta);
    expect(p2!.data.eta).toBe(eta);
    expect(p2!.data.etaIso).toBe(new Date(eta * 1000).toISOString());
    expect(p2!.data.secondsToEta).toBe(eta - Math.floor(NOW / 1000));
    // At proposal time the eta is in the future.
    const atProposal = alertsForEvents([ev[1]!], ev[1]!.ts.getTime())[0]!;
    expect(atProposal.data.secondsToEta as number).toBeGreaterThan(0);
    expect(atProposal.data.etaPassed).toBe(false);
  });

  test('fleet_frozen names the reason and who', () => {
    const frozen = alerts.find((a) => a.data.kind === 'fleet_frozen')!;
    const claimed = decoded.find((e) => e.kind === 'claimed')!;
    expect(frozen.data).toMatchObject({ reason: 'claimed', by: claimed.data.hunter });
    expect(frozen.summary).toBe(`fleet frozen: bounty claimed by ${claimed.data.hunter}`);
    expect(frozen.eventId).toBe(decoded.find((e) => e.kind === 'fleet_frozen')!.id);
  });

  test('ids are derived from the cause, so re-evaluation yields the same alerts', () => {
    const again = alertsForEvents(decoded, NOW + 60_000);
    expect(again.map((a) => a.id)).toEqual(alerts.map((a) => a.id));
    expect(new Set(alerts.map((a) => a.id)).size).toBe(alerts.length);
    expect(alerts[0]!.id).toBe(`${TW}:Info.1.M.1:${alerts[0]!.eventId}`);
  });

  test('events from other contracts never alert', () => {
    const foreign = decoded.map((e) => ({ ...e, contract: contractId(9) }));
    expect(alertsForEvents(foreign, NOW)).toEqual([]);
  });
});

describe('rules on XDR-encoded events the fixture lacks', () => {
  test('fleet_frozen by breach is Tamper.3.M.3 and names the pool', () => {
    const pool = contractId(5);
    const e = encodeEvent('fleet_frozen', [
      ['reason', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Breach'), addr(pool)])],
      ['frozen_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 1))],
      ['ledger', nativeToScVal(6_390_000, { type: 'u32' })],
    ]);
    const [a] = alertsForEvents([e], NOW);
    expect(a).toMatchObject({ monitorId: 'Tamper.3.M.3', severity: 'critical' });
    expect(a!.data).toMatchObject({ reason: 'breach', by: pool });
  });

  test('ownership_transfer is Elevation.1.M.1 critical; live_until_ledger 0 marks a cancel', () => {
    const fields = (until: number): [string, xdr.ScVal][] => [
      ['old_owner', addr(OWNER)],
      ['new_owner', addr(NEW_OWNER)],
      ['live_until_ledger', nativeToScVal(until, { type: 'u32' })],
    ];
    const [propose] = alertsForEvents([encodeEvent('ownership_transfer', fields(6_400_000))], NOW);
    expect(propose).toMatchObject({ monitorId: 'Elevation.1.M.1', severity: 'critical' });
    expect(propose!.data).toMatchObject({ oldOwner: OWNER, newOwner: NEW_OWNER, cancel: false });
    const [cancel] = alertsForEvents([encodeEvent('ownership_transfer', fields(0), 6_390_001)], NOW);
    expect(cancel!.data.cancel).toBe(true);
    expect(cancel!.summary).toBe('ownership transfer cancelled');
  });

  test('ownership_transfer_completed is Elevation.1.M.1 critical', () => {
    const [a] = alertsForEvents([encodeEvent('ownership_transfer_completed', [['new_owner', addr(NEW_OWNER)]])], NOW);
    expect(a).toMatchObject({ monitorId: 'Elevation.1.M.1', severity: 'critical' });
    expect(a!.data.newOwner).toBe(NEW_OWNER);
  });
});

describe('Repudiate.1.M.1 and DoS.2.M.1 rules', () => {
  const at = new Date(NOW);
  test('a tag change alerts only when no fleet_frozen or patch_applied explains it', () => {
    const prev = { hash: 'aa', ledger: 100 };
    expect(tagChangeAlert(TW, prev, { hash: 'aa', ledger: 200 }, 0, at)).toBeNull();
    expect(tagChangeAlert(TW, prev, { hash: 'bb', ledger: 200 }, 1, at)).toBeNull();
    const a = tagChangeAlert(TW, prev, { hash: 'bb', ledger: 200 }, 0, at)!;
    expect(a).toMatchObject({ monitorId: 'Repudiate.1.M.1', severity: 'critical', id: `${TW}:Repudiate.1.M.1:200:bb` });
    expect(a.data).toEqual({ previousHash: 'aa', currentHash: 'bb', fromLedger: 100, toLedger: 200 });
  });

  test('TTL alert below one day, keyed by the expiring ledger', () => {
    expect(ttlAlert(TW, { latestLedger: 1_000, minLedgersLeft: TTL_ALERT_LEDGERS }, at)).toBeNull();
    expect(ttlAlert(TW, { latestLedger: 1_000, minLedgersLeft: null }, at)).toBeNull();
    const a = ttlAlert(TW, { latestLedger: 1_000, minLedgersLeft: TTL_ALERT_LEDGERS - 1 }, at)!;
    expect(a).toMatchObject({ monitorId: 'DoS.2.M.1', severity: 'high', id: `${TW}:DoS.2.M.1:${1_000 + TTL_ALERT_LEDGERS - 1}` });
    // Same expiry seen a tick later: same id, so it does not alert again.
    expect(ttlAlert(TW, { latestLedger: 1_100, minLedgersLeft: TTL_ALERT_LEDGERS - 101 }, at)!.id).toBe(a.id);
  });
});

/** Captures webhook POSTs like a real receiver would see them. */
function receiver(status = 200) {
  const calls: { url: string; init: RequestInit; body: string }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: String(init.body) });
    return new Response('ok', { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const sample = (over: Partial<AlertInput> = {}): AlertInput => ({
  ...alertsForEvents(decoded, NOW)[0]!,
  occurredAt: new Date(NOW - 10_000),
  ...over,
});

