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

