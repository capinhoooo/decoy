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

