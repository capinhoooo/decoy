import { afterEach, describe, expect, test } from 'bun:test';
import type { FastifyInstance } from 'fastify';
import { PublicError, upstreamFailed } from '../src/lib/errors.ts';
import type { FleetView, StatusView } from '../src/services/chain.ts';
import {
  DECOY,
  FakeChain,
  FakeDeployments,
  FakeEvents,
  HUNTER,
  PROD,
  TRIPWIRE,
  makeApp,
} from './helpers.ts';

const deployed = () =>
  new FakeDeployments({ tripwireId: TRIPWIRE, deployLedger: 100, source: 'proofs' }, {
    contracts: { tripwire: TRIPWIRE },
  });

const SALT = '0f'.repeat(32);

const TTL = {
  latestLedger: 123,
  tripwireInstance: 220,
  tagEntry: 221,
  code: 222,
  codeHash: 'cd'.repeat(32),
  sentinelInstance: 224,
  sentinelCode: 225,
  sentinelCodeHash: 'cd'.repeat(32),
  pools: [{ address: DECOY, liveUntilLedgerSeq: 223 }],
  minLedgersLeft: 97,
  missing: [],
};

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

describe('GET /health', () => {
  test('200 when the database answers', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: 'ok', deployed: false });
  });

  test('503 when the database is down', async () => {
    const events = new FakeEvents();
    events.up = false;
    ({ app } = await makeApp({ events, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'degraded', db: 'down', deployed: true });
  });
});

describe('GET /v1/status', () => {
  test('reports not deployed without inventing data', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/v1/status' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deployed: false, status: 'not deployed' });
  });

  test('returns the chain view as is', async () => {
    const chain = new FakeChain();
    const view: StatusView = {
      deployed: true,
      tripwire: TRIPWIRE,
      source: 'proofs',
      latestLedger: 123,
      status: { state: 'frozen', reason: 'claimed', by: HUNTER, ledger: 120 },
      pending: null,
      config: {
        tag: 'decoy-pool',
        frozenHash: 'cd'.repeat(32),
        bountyToken: PROD,
        bounty: '1000000000',
        patchDelaySecs: 120,
        registry: PROD,
        registryName: 'decoy-pool',
      },
      tagHash: 'cd'.repeat(32),
      identical: true,
      versions: [99, 99],
      owner: HUNTER,
      sentinel: PROD,
      ttl: TTL,
    };
    chain.statusView = view;
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/v1/status' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(view);
    expect(res.headers['cache-control']).toBe('public, max-age=5');
  });

  test('RPC failure surfaces as a fixed 502 message', async () => {
    const chain = new FakeChain();
    chain.failWith = upstreamFailed();
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/v1/status' });
    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe('RPC_UNAVAILABLE');
  });

  test('unexpected errors never leak their message or stack', async () => {
    const chain = new FakeChain();
    chain.failWith = new Error('connect ECONNREFUSED 10.0.0.7:5432 password=hunter2');
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/v1/status' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ statusCode: 500, code: 'INTERNAL', message: 'Internal Server Error' });
    expect(res.body).not.toContain('hunter2');
    expect(res.body).not.toContain('stack');
  });
});

describe('GET /v1/fleet', () => {
  test('returns pools with executable, hash and TTL', async () => {
    const chain = new FakeChain();
    const view: FleetView = {
      deployed: true,
      tripwire: TRIPWIRE,
      tag: { owner: TRIPWIRE, name: 'decoy-pool' },
      tagHash: 'ab'.repeat(32),
      latestLedger: 10,
      status: { state: 'armed' },
      sentinel: PROD,
      ttl: TTL,
      pools: [
        {
          address: DECOY,
          index: 0,
          role: 'decoy',
          executable: { type: 'externalRef', owner: TRIPWIRE, tag: 'decoy-pool' },
          followsTag: true,
          resolvedHash: 'ab'.repeat(32),
          version: 1,
          state: { reserveA: '10', reserveB: '20', totalShares: '14' },
          health: { num: '200', den: '196' },
          checkpoint: { num: '200', den: '196' },
          paused: false,
          breached: false,
          liveUntilLedgerSeq: 999,
          error: null,
        },
      ],
    };
    chain.fleetView = view;
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/v1/fleet' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(view);
  });
});

describe('GET /v1/events', () => {
  const seed = (events: FakeEvents) => {
    for (let i = 1; i <= 5; i++) {
      events.rows.push({
        tripwire: TRIPWIRE,
        id: `${String(i).padStart(19, '0')}-0000000001`,
        contract: TRIPWIRE,
        kind: i % 2 ? 'claimed' : 'fleet_frozen',
        data: { n: i },
        ledger: i,
        txHash: 'aa'.repeat(32),
        ts: new Date(0).toISOString(),
      });
    }
    events.rows.push({ ...events.rows[0]!, tripwire: PROD, id: '9'.repeat(19) + '-0000000001' });
  };

  test('not deployed returns an empty list', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/v1/events' });
    expect(res.json()).toEqual({ deployed: false, tripwire: null, events: [], next: null });
  });

  test('pages newest first, scoped to the current tripwire', async () => {
    const events = new FakeEvents();
    seed(events);
    ({ app } = await makeApp({ events, deployments: deployed() }));
    const first = (await app.inject({ method: 'GET', url: '/v1/events?limit=2' })).json();
    expect(first.events.map((e: { ledger: number }) => e.ledger)).toEqual([5, 4]);
    expect(first.next).toBe(first.events[1].id);
    const second = (
      await app.inject({ method: 'GET', url: `/v1/events?limit=2&before=${first.next}` })
    ).json();
    expect(second.events.map((e: { ledger: number }) => e.ledger)).toEqual([3, 2]);
  });

  test('filters by kind', async () => {
    const events = new FakeEvents();
    seed(events);
    ({ app } = await makeApp({ events, deployments: deployed() }));
    const res = (await app.inject({ method: 'GET', url: '/v1/events?kind=fleet_frozen' })).json();
    expect(res.events.map((e: { kind: string }) => e.kind)).toEqual(['fleet_frozen', 'fleet_frozen']);
    expect(res.next).toBeNull();
  });

  test.each([
    ['limit above 100', '/v1/events?limit=101'],
    ['limit zero', '/v1/events?limit=0'],
    ['non numeric limit', '/v1/events?limit=ten'],
    ['kind with SQL', "/v1/events?kind=claimed'%20OR%201=1"],
    ['kind uppercase', '/v1/events?kind=Claimed'],
    ['malformed cursor', '/v1/events?before=abc'],
    ['unknown parameter', '/v1/events?tripwire=CXXX'],
  ])('rejects %s with 400', async (_name, url) => {
    ({ app } = await makeApp({ deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(400);
  });
});

describe('GET /v1/verify', () => {
  test('reports not deployed', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/v1/verify' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deployed: false, status: 'not deployed' });
  });

  test('returns the checks as the chain computed them', async () => {
    const chain = new FakeChain();
    chain.verifyView = {
      tripwire: TRIPWIRE,
      latestLedger: 9,
      verified: false,
      checks: [
        { id: 'tag-published', label: 'x', ok: false, expected: 'a'.repeat(64), actual: 'none' },
      ],
    };
    ({ app } = await makeApp({ chain }));
    const res = await app.inject({ method: 'GET', url: '/v1/verify' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(chain.verifyView);
  });

  test('RPC failure keeps its fixed public message', async () => {
    const chain = new FakeChain();
    chain.failWith = upstreamFailed();
    ({ app } = await makeApp({ chain }));
    const res = await app.inject({ method: 'GET', url: '/v1/verify' });
    expect(res.statusCode).toBe(502);
  });
});

describe('GET /v1/proofs', () => {
  test('404 when the proofs file is absent', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/v1/proofs' });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('NOT_DEPLOYED');
  });

  test('serves the file content', async () => {
    ({ app } = await makeApp({ deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: '/v1/proofs' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ contracts: { tripwire: TRIPWIRE } });
  });
});

describe('GET /v1/commitment', () => {
  const url = (q: Record<string, string>) => `/v1/commitment?${new URLSearchParams(q)}`;

  test('passes validated, lower cased input to the chain', async () => {
    const chain = new FakeChain();
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({
      method: 'GET',
      url: url({ hunter: HUNTER, exploit: DECOY, salt: SALT.toUpperCase() }),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tripwire: TRIPWIRE, commitment: 'ab'.repeat(32), committedAt: 42 });
    expect(chain.commitmentCalls).toEqual([[HUNTER, DECOY, SALT]]);
  });

  const badChecksum = HUNTER.slice(0, -1) + (HUNTER.endsWith('A') ? 'B' : 'A');
  test.each([
    ['missing salt', { hunter: HUNTER, exploit: DECOY }],
    ['short salt', { hunter: HUNTER, exploit: DECOY, salt: 'ab' }],
    ['non hex salt', { hunter: HUNTER, exploit: DECOY, salt: 'zz'.repeat(32) }],
    ['hunter with a bad checksum', { hunter: badChecksum, exploit: DECOY, salt: SALT }],
    ['account as exploit', { hunter: HUNTER, exploit: HUNTER, salt: SALT }],
    ['secret seed as hunter', { hunter: 'S' + HUNTER.slice(1), exploit: DECOY, salt: SALT }],
    ['extra parameter', { hunter: HUNTER, exploit: DECOY, salt: SALT, x: '1' }],
  ])('rejects %s with 400 before touching the chain', async (_name, q) => {
    const chain = new FakeChain();
    ({ app } = await makeApp({ chain, deployments: deployed() }));
    const res = await app.inject({ method: 'GET', url: url(q as Record<string, string>) });
    expect(res.statusCode).toBe(400);
    expect(chain.commitmentCalls).toEqual([]);
  });

  test('503 with a clear message when not deployed', async () => {
    const chain = new FakeChain();
    chain.failWith = new PublicError(503, 'NOT_DEPLOYED', 'Tripwire is not deployed');
    ({ app } = await makeApp({ chain }));
    const res = await app.inject({ method: 'GET', url: url({ hunter: HUNTER, exploit: DECOY, salt: SALT }) });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('NOT_DEPLOYED');
  });
});

describe('GET /v1/errors', () => {
  test('serves both error maps, keyed by contract since codes overlap', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/v1/errors' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.tripwire['5']).toBe('GreedyExploit');
    expect(body.tripwire['2203']).toBe('TransferExpired');
    expect(body.tripwire['18']).toBe('NotFirstCommit');
    expect(body.tripwire['19']).toBe('NotWasmExploit');
    expect(body.tripwire['16']).toBeUndefined();
    expect(body.pool['1000']).toBe('EnforcedPause');
    expect(body.pool['2']).toBe('Slippage');
    expect(body.pool['1']).toBeUndefined();
  });
});

describe('HTTP hardening', () => {
  test('unknown routes return a JSON 404', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/example' });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('NOT_FOUND');
  });

  test('CORS allows only configured origins', async () => {
    ({ app } = await makeApp());
    const ok = await app.inject({
      method: 'GET',
      url: '/v1/status',
      headers: { origin: 'http://localhost:3200' },
    });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3200');
    const evil = await app.inject({
      method: 'GET',
      url: '/v1/status',
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('security headers are set', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
  });

  test('rate limit returns 429', async () => {
    ({ app } = await makeApp({ config: { rateLimitMax: 2 } }));
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await app.inject({ method: 'GET', url: '/v1/status' })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
  });

  test('write methods are not routed', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ method: 'POST', url: '/v1/status', payload: {} });
    expect(res.statusCode).toBe(404);
  });
});
