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

describe('alert delivery', () => {
  const SECRET = 'test-secret-0123456789';

  test('signs the exact body with HMAC-SHA256, verifiable by the receiver', async () => {
    const { calls, fetchImpl } = receiver();
    const sink = new AlertSink(silent, { url: 'https://hooks.example/decoy', secret: SECRET, maxAgeSec: 3600 }, fetchImpl, 100, () => NOW);
    sink.deliver([sample()]);
    await sink.drain();
    expect(calls).toHaveLength(1);
    const { init, body } = calls[0]!;
    const headers = init.headers as Record<string, string>;
    const expected = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
    expect(headers[SIGNATURE_HEADER]).toBe(expected);
    expect(signBody(body, SECRET)).toBe(expected);
    expect(signBody(body, 'another-secret-0123')).not.toBe(expected);
    expect(JSON.parse(body)).toMatchObject({ monitorId: 'Info.1.M.1', severity: 'critical', tripwire: TW });
    expect(body).toBe(webhookBody(sample()));
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test('no secret means no signature header', async () => {
    const { calls, fetchImpl } = receiver();
    const sink = new AlertSink(silent, { url: 'https://hooks.example/x', secret: undefined, maxAgeSec: 3600 }, fetchImpl, 100, () => NOW);
    sink.deliver([sample()]);
    await sink.drain();
    expect((calls[0]!.init.headers as Record<string, string>)[SIGNATURE_HEADER]).toBeUndefined();
  });

  test('always logs at warn or error with the monitor id, even without a webhook', () => {
    const { log, lines } = capturingLogger();
    new AlertSink(log, null).deliver([sample(), sample({ id: 'x', monitorId: 'Tamper.1.M.2', severity: 'info' })]);
    expect(lines.map((l) => [l.alert, l.level])).toEqual([
      ['Info.1.M.1', 50],
      ['Tamper.1.M.2', 40],
    ]);
  });

  test('causes older than the age window are stored and logged but not posted', async () => {
    const { calls, fetchImpl } = receiver();
    const sink = new AlertSink(silent, { url: 'https://h.example', secret: SECRET, maxAgeSec: 60 }, fetchImpl, 100, () => NOW);
    sink.deliver([sample({ occurredAt: new Date(NOW - 61_000) })]);
    await sink.drain();
    expect(calls).toEqual([]);
  });

  test('deliver returns at once; a hung receiver never blocks the caller', () => {
    const fetchImpl = (() => new Promise(() => {})) as unknown as typeof fetch;
    const sink = new AlertSink(silent, { url: 'https://h.example', secret: SECRET, maxAgeSec: 3600 }, fetchImpl, 100, () => NOW);
    const t0 = performance.now();
    sink.deliver([sample(), sample({ id: 'b' })]);
    expect(performance.now() - t0).toBeLessThan(50);
  });

  test('a full queue drops deliveries instead of growing, and nothing is retried', async () => {
    let posts = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetchImpl = (async () => {
      posts++;
      await gate;
      return new Response('', { status: 500 });
    }) as unknown as typeof fetch;
    const { log, lines } = capturingLogger();
    const sink = new AlertSink(log, { url: 'https://h.example', secret: SECRET, maxAgeSec: 3600 }, fetchImpl, 2, () => NOW);
    sink.deliver([sample({ id: 'a' }), sample({ id: 'b' }), sample({ id: 'c' })]);
    release();
    await sink.drain();
    expect(posts).toBe(2);
    expect(lines.filter((l) => l.msg === 'alert webhook queue full, delivery dropped (alert is stored)')).toHaveLength(1);
    expect(lines.filter((l) => l.msg === 'alert webhook rejected')).toHaveLength(2);
  });

  test('network failures are logged at warn and never throw', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const { log, lines } = capturingLogger();
    const sink = new AlertSink(log, { url: 'https://h.example/path', secret: SECRET, maxAgeSec: 3600 }, fetchImpl, 100, () => NOW);
    sink.deliver([sample()]);
    await sink.drain();
    const fail = lines.find((l) => l.msg === 'alert webhook failed')!;
    expect(fail.level).toBe(40);
    expect(fail.target).toBe('https://h.example');
  });
});

describe('webhook config', () => {
  const base = { DATABASE_URL: 'postgresql://d:d@localhost:5433/d' };

  test.each([
    'https://hooks.example.com/decoy',
    'http://localhost:9999/hook',
    'http://127.0.0.1:9999/hook',
    'http://[::1]:9999/hook',
    'http://host.docker.internal:9999/hook',
  ])('accepts %s', (url) => {
    expect(webhookUrlProblem(url)).toBeNull();
    expect(loadConfig({ ...base, ALERT_WEBHOOK_URL: url }).alertWebhookUrl).toBe(url);
  });

  test.each([
    ['http to a remote host', 'http://hooks.example.com/decoy'],
    ['http to a private IP', 'http://10.0.0.5/hook'],
    ['another scheme', 'ftp://localhost/hook'],
    ['credentials in the URL', 'https://user:pass@hooks.example.com/'],
    ['not a URL', 'hooks.example.com'],
  ])('rejects %s', (_name, url) => {
    expect(webhookUrlProblem(url)).not.toBeNull();
    expect(() => loadConfig({ ...base, ALERT_WEBHOOK_URL: url })).toThrow('ALERT_WEBHOOK_URL');
  });

  test('secret rules: at least 16 characters, and only with a URL', () => {
    expect(() => loadConfig({ ...base, ALERT_WEBHOOK_URL: 'https://h.example', ALERT_WEBHOOK_SECRET: 'short' })).toThrow('16');
    expect(() => loadConfig({ ...base, ALERT_WEBHOOK_SECRET: 'x'.repeat(32) })).toThrow('without ALERT_WEBHOOK_URL');
    expect(loadConfig(base).alertWebhookMaxAgeSec).toBe(3600);
  });
});

/** Chain fake answering what the indexer reads, serving the real live events. */
function chainFake() {
  const state = { latest: 6_400_000, tag: 'aa'.repeat(32) as string | null, pages: [] as { events: typeof live.events; cursor: string }[] };
  const fake = {
    server: {
      getHealth: async () => ({ latestLedger: state.latest, oldestLedger: 6_380_000 }),
      getEvents: async () => ({ ...(state.pages.shift() ?? { events: [], cursor: cursorBefore(state.latest + 1) }), latestLedger: state.latest }),
    },
    spec: async () => SPEC,
    simulate: async (_id: string, method: string) => {
      if (method === 'fleet') return xdr.ScVal.scvVec([]);
      throw new Error(method);
    },
    simulateAt: async (_id: string, method: string) => {
      if (method !== 'tag_hash') throw new Error(method);
      const retval = state.tag ? xdr.ScVal.scvBytes(Buffer.from(state.tag, 'hex')) : xdr.ScVal.scvVoid();
      return { retval, latestLedger: state.latest };
    },
  };
  return { state, soroban: fake as unknown as Soroban };
}

describe('indexer alerting', () => {
  const deployments = () => new FakeDeployments({ tripwireId: TW, deployLedger: 6_389_372, source: 'proofs' });

  test('each event alerts once across rescans, rewinds and restarts', async () => {
    const store = new FakeStore();
    const { log, lines } = capturingLogger();
    const sink = new AlertSink(log, null);
    const { state, soroban } = chainFake();
    const run = createEventsIndexer({ deployments: deployments(), soroban, store, sink, log });

    state.pages = [{ events: live.events, cursor: cursorBefore(state.latest + 1) }];
    await run();
    // The fleet() fake is empty, so fleet_deployed rewound the cursor; the next run rescans the same ledgers.
    state.pages = [{ events: live.events, cursor: cursorBefore(state.latest + 1) }];
    await run();
    // A restart: new process, same database.
    const restarted = createEventsIndexer({ deployments: deployments(), soroban, store, sink, log });
    state.pages = [{ events: live.events, cursor: cursorBefore(state.latest + 1) }];
    await restarted();

    const fired = lines.filter((l) => typeof l.alert === 'string').map((l) => l.alert);
    expect(fired).toEqual(['Info.1.M.1', 'Tamper.1.M.1', 'Tamper.1.M.1', 'Tamper.1.M.2', 'Info.1.M.2']);
    expect(store.alerts.size).toBe(5);
  });

  test('backfill alerts events that were indexed before alerting existed', async () => {
    const store = new FakeStore();
    for (const e of decoded) store.events.set(`${TW}|${e.id}`, e);
    const { log, lines } = capturingLogger();
    const { soroban } = chainFake();
    await createEventsIndexer({ deployments: deployments(), soroban, store, sink: new AlertSink(log, null), log })();
    expect(lines.filter((l) => typeof l.alert === 'string')).toHaveLength(5);
  });

  test('Repudiate.1.M.1: first read is a baseline; an unexplained change alerts once; an explained one does not', async () => {
    const store = new FakeStore();
    const { log, lines } = capturingLogger();
    const { state, soroban } = chainFake();
    const run = createEventsIndexer({ deployments: deployments(), soroban, store, sink: new AlertSink(log, null), log });
    const repudiations = () => lines.filter((l) => l.alert === 'Repudiate.1.M.1');

    await run();
    expect(store.cursors.get(`taghash:${TW}`)).toMatchObject({ value: 'aa'.repeat(32), ledger: 6_400_000 });
    expect(repudiations()).toHaveLength(0);

    // The hash moves with no tripwire event in between.
    state.latest = 6_400_010;
    state.tag = 'bb'.repeat(32);
    await run();
    expect(repudiations()).toHaveLength(1);
    expect(repudiations()[0]!.data).toEqual({ previousHash: 'aa'.repeat(32), currentHash: 'bb'.repeat(32), fromLedger: 6_400_000, toLedger: 6_400_010 });
    await run();
    expect(repudiations()).toHaveLength(1);

    // The hash moves again, but a patch_applied in the window explains it.
    const applied = { ...decoded.find((e) => e.kind === 'patch_applied')!, id: 'patch-in-window', ledger: 6_400_015 };
    store.events.set(`${TW}|${applied.id}`, applied);
    state.latest = 6_400_020;
    state.tag = 'cc'.repeat(32);
    await run();
    expect(repudiations()).toHaveLength(1);
    expect(store.cursors.get(`taghash:${TW}`)?.value).toBe('cc'.repeat(32));
  });

  test('Repudiate.1.M.1 waits while the indexer is behind the read', async () => {
    const store = new FakeStore();
    const { state, soroban } = chainFake();
    // The page ends one ledger short of the read, so a setter event could still be unindexed.
    state.pages = [{ events: [], cursor: cursorBefore(state.latest) }, { events: [], cursor: cursorBefore(state.latest) }];
    const run = createEventsIndexer({ deployments: deployments(), soroban, store, sink: new AlertSink(silent, null), log: silent });
    const original = soroban.server.getEvents;
    let calls = 0;
    (soroban.server as { getEvents: unknown }).getEvents = async (r: never) => (calls++ < 20 ? { events: [], cursor: cursorBefore(state.latest), latestLedger: state.latest + 5 } : original(r));
    await run();
    expect(store.cursors.has(`taghash:${TW}`)).toBe(false);
  });
});

describe('GET /v1/alerts', () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  const seeded = () => {
    const events = new FakeEvents();
    alertsForEvents(decoded, NOW).forEach((a, i) =>
      events.alertRows.push({
        tripwire: TW,
        id: a.id,
        monitorId: a.monitorId,
        severity: a.severity,
        eventId: a.eventId,
        ledger: a.ledger + i * 0,
        data: { summary: a.summary },
        createdAt: new Date(NOW).toISOString(),
      }),
    );
    events.alertRows.push({ ...events.alertRows[0]!, tripwire: contractId(77), id: `${contractId(77)}:Info.1.M.1:x` });
    return events;
  };
  const deployed = () => new FakeDeployments({ tripwireId: TW, deployLedger: 1, source: 'proofs' });

  test('lists the current tripwire newest first and pages with before', async () => {
    ({ app } = await makeApp({ events: seeded(), deployments: deployed() }));
    const first = (await app.inject({ method: 'GET', url: '/v1/alerts?limit=2' })).json();
    expect(first.tripwire).toBe(TW);
    expect(first.alerts.map((a: { monitorId: string }) => a.monitorId)).toEqual(['Info.1.M.2', 'Tamper.1.M.2']);
    const second = (await app.inject({ method: 'GET', url: `/v1/alerts?limit=10&before=${encodeURIComponent(first.next)}` })).json();
    expect(second.alerts.map((a: { monitorId: string }) => a.monitorId)).toEqual(['Tamper.1.M.1', 'Tamper.1.M.1', 'Info.1.M.1']);
    expect(second.next).toBeNull();
  });

  test('not deployed returns an empty list', async () => {
    ({ app } = await makeApp());
    expect((await app.inject({ method: 'GET', url: '/v1/alerts' })).json()).toEqual({ deployed: false, tripwire: null, alerts: [], next: null });
  });

  test.each(['/v1/alerts?limit=0', '/v1/alerts?limit=101', '/v1/alerts?before=nope', "/v1/alerts?before=x'%20OR%201=1", '/v1/alerts?severity=critical'])(
    'rejects %s with 400',
    async (url) => {
      ({ app } = await makeApp({ deployments: deployed() }));
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    },
  );
});
