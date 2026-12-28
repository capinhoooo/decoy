import { describe, expect, test } from 'bun:test';
import { createFetchRouter } from '../src/http/fetch-router.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { ZkView } from '../src/services/zk.ts';
import { FakeChain, FakeDeployments, FakeEvents, FakeRelay, FakeZk, HUNTER, makeApp, testConfig, TRIPWIRE, contractId } from './helpers.ts';

const EXPLOIT = 'CB536TLBYL5YUQDQY2KTDVIJYSIG7K6REHSR3PF2C6BBXY3M7SLWWBO5';
const SALT = 'ab'.repeat(32);
const SPENT = '0a50a9dd18ca838989fd4f995ae1ecbb8682c324018d15d6f12c1e43e5fb00d1';

const ZK_VIEW = {
  deployed: true,
  network: 'testnet',
  claimer: contractId(20),
  tripwire: contractId(21),
  decoy: contractId(22),
  production: [contractId(23)],
  status: { state: 'Frozen', reason: 'Claimed', by: contractId(20), ledger: 6474563 },
  versions: [99, 99],
  tree: { depth: 20, nextIndex: 3, latestRoot: 'cd'.repeat(32) },
  events: [
    {
      id: '0027808036341022720-0000000007',
      kind: 'anon_claimed',
      data: { nullifier_hash: SPENT, recipient: HUNTER, wasm_hash: 'ef'.repeat(32) },
      ledger: 6474563,
      txHash: 'b8'.repeat(32),
      ts: '2026-12-27T18:34:35.000Z',
      // Not in the response schema: both stacks must drop it.
      contract: contractId(20),
    },
  ],
  claims: [
    {
      txHash: 'b8'.repeat(32),
      nullifierHash: SPENT,
      recipient: HUNTER,
      wasmHash: 'ef'.repeat(32),
      ledger: 6474563,
      ts: '2026-12-27T18:34:35.000Z',
      spent: true,
    },
  ],
  limits: { claimInstructions: 117972828, instructionLimit: 400000000, envelopeBytes: 10396, feeChargedStroops: '105851' },
} as unknown as ZkView;

async function pair(
  opts: { file?: Record<string, unknown> | null; up?: boolean; now?: () => number; zkOff?: boolean } = {},
) {
  const chain = new FakeChain();
  const zk = new FakeZk();
  if (!opts.zkOff) {
    zk.viewValue = ZK_VIEW;
    zk.spent.add(SPENT);
    zk.leavesValue = {
      claimer: contractId(20),
      leaves: [0, 1, 2].map((index) => ({ index, leaf: 'aa'.repeat(32), root: 'bb'.repeat(32), ledger: 6474500 + index, txHash: 'cc'.repeat(32) })),
      nextIndex: 3,
    };
  }
  const events = new FakeEvents();
  events.up = opts.up ?? true;
  events.rows.push({
    tripwire: TRIPWIRE,
    id: '0000000000000000001-0000000000',
    contract: TRIPWIRE,
    kind: 'claimed',
    data: { bounty: '1' },
    ledger: 1,
    txHash: 'aa',
    ts: '2026-12-26T00:00:00.000Z',
    // Not in the response schema: both stacks must drop it.
    secret: 'x',
  } as never);
  const deployments = new FakeDeployments(
    { tripwireId: TRIPWIRE, deployLedger: 1, source: 'proofs' },
    opts.file === undefined ? { contracts: { tripwire: TRIPWIRE } } : opts.file,
  );
  const { app } = await makeApp({ chain, events, deployments, zk });
  const router = createFetchRouter({
    chain,
    events,
    alerts: events,
    db: events,
    deployments,
    zk,
    relay: new FakeRelay(),
    corsOrigins: testConfig.corsOrigins,
    rateLimitMax: testConfig.rateLimitMax,
    log: createLogger('silent'),
    now: opts.now,
  });
  return { app, router };
}

const PATHS = [
  '/health',
  '/v1/status',
  '/v1/fleet',
  '/v1/verify',
  '/v1/errors',
  '/v1/proofs',
  '/v1/events',
  '/v1/events?limit=1&kind=claimed',
  '/v1/events?limit=abc',
  '/v1/events?limit=0',
  '/v1/events?extra=1',
  '/v1/events?before=bad',
  '/v1/alerts?limit=5',
  `/v1/commitment?hunter=${HUNTER}&exploit=${EXPLOIT}&salt=${SALT}`,
  `/v1/commitment?hunter=${HUNTER}&exploit=${EXPLOIT}`,
  `/v1/commitment?hunter=${HUNTER}&exploit=${EXPLOIT.slice(0, -1)}A&salt=${SALT}`,
  '/v1/zk',
  '/v1/zk?x=1',
  `/v1/zk/nullifier/${SPENT}`,
  `/v1/zk/nullifier/${'00'.repeat(32)}`,
  `/v1/zk/nullifier/${SPENT.toUpperCase()}`,
  `/v1/zk/nullifier/${SPENT.slice(1)}`,
  `/v1/zk/nullifier/${SPENT}0`,
  `/v1/zk/nullifier/0x${SPENT.slice(2)}`,
  `/v1/zk/nullifier/${SPENT}/extra`,
  '/v1/zk/nullifier',
  '/v1/zk/leaves',
  '/v1/zk/leaves?from=1&limit=1',
  '/v1/zk/leaves?from=3',
  '/v1/zk/leaves?limit=0',
  '/v1/zk/leaves?limit=1001',
  '/v1/zk/leaves?from=-1',
  '/v1/zk/leaves?from=x',
  '/v1/zk/leaves?extra=1',
  '/v1/zk/leaves/extra',
  '/nope',
];

describe('fetch router matches the Fastify app', () => {
  for (const path of PATHS) {
    test(path, async () => {
      const { app, router } = await pair();
      const f = await app.inject({ method: 'GET', url: path });
      const w = await router(new Request(`http://api.test${path}`));
      expect(w.status).toBe(f.statusCode);
      const fb = f.json() as Record<string, unknown>;
      const wb = (await w.json()) as Record<string, unknown>;
      if (f.statusCode === 400 && fb.code === 'FST_ERR_VALIDATION') {
        // Ajv's wording differs; the status and code are the contract.
        expect(wb.code).toBe('FST_ERR_VALIDATION');
      } else {
        expect(wb).toEqual(fb);
      }
      expect(w.headers.get('cache-control')).toBe((f.headers['cache-control'] as string) ?? null);
      expect(w.headers.get('content-security-policy')).toBe(f.headers['content-security-policy'] as string);
    });
  }

  test('503 when the database is down, 404 without proofs', async () => {
    const down = await pair({ up: false, file: null });
    for (const path of ['/health', '/v1/proofs']) {
      const f = await down.app.inject({ method: 'GET', url: path });
      const w = await down.router(new Request(`http://api.test${path}`));
      expect(w.status).toBe(f.statusCode);
      expect(await w.json()).toEqual(f.json());
    }
  });

  test('ZK off: /v1/zk is {deployed:false}, nullifier lookups are 404 NOT_DEPLOYED on both stacks', async () => {
    const off = await pair({ zkOff: true });
    for (const path of ['/v1/zk', '/v1/zk/leaves', `/v1/zk/nullifier/${SPENT}`, `/v1/zk/nullifier/${SPENT.toUpperCase()}`]) {
      const f = await off.app.inject({ method: 'GET', url: path });
      const w = await off.router(new Request(`http://api.test${path}`));
      expect(w.status).toBe(f.statusCode);
      const wb = (await w.json()) as Record<string, unknown>;
      if (f.statusCode === 400) expect(wb.code).toBe('FST_ERR_VALIDATION');
      else expect(wb).toEqual(f.json());
    }
    const f = await off.app.inject({ method: 'GET', url: '/v1/zk' });
    expect(f.json()).toEqual({ deployed: false });
  });

  test('malformed path encoding: same 400 body; the Worker also keeps security headers', async () => {
    // Fastify answers bad URLs before helmet runs, so only the Worker sets CSP here.
    const { app, router } = await pair();
    const path = '/v1/zk/nullifier/%zz';
    const f = await app.inject({ method: 'GET', url: path });
    const w = await router(new Request(`http://api.test${path}`));
    expect(w.status).toBe(400);
    expect(f.statusCode).toBe(400);
    expect(await w.json()).toEqual(f.json());
    expect(w.headers.get('content-security-policy')).toBe("default-src 'none';frame-ancestors 'none'");
  });

  test('nullifier lookups share one 20 a minute bucket across hashes', async () => {
    let t = 0;
    const { router } = await pair({ now: () => t });
    const req = (i: number) =>
      router(
        new Request(`http://api.test/v1/zk/nullifier/${i.toString(16).padStart(64, '0')}`, {
          headers: { 'cf-connecting-ip': '1.2.3.4' },
        }),
      );
    for (let i = 0; i < 20; i++) expect((await req(i)).status).toBe(200);
    expect((await req(20)).status).toBe(429);
    // Other routes keep the shared bucket.
    const other = await router(new Request('http://api.test/v1/zk', { headers: { 'cf-connecting-ip': '1.2.3.4' } }));
    expect(other.status).toBe(200);
    t += 60_000;
    expect((await req(21)).status).toBe(200);
  });

  test('CORS: allowed origin echoed, others not', async () => {
    const { router } = await pair();
    const ok = await router(new Request('http://api.test/v1/status', { headers: { origin: 'http://localhost:3200' } }));
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:3200');
    const no = await router(new Request('http://api.test/v1/status', { headers: { origin: 'https://evil.test' } }));
    expect(no.headers.get('access-control-allow-origin')).toBeNull();
    const pre = await router(
      new Request('http://api.test/v1/status', { method: 'OPTIONS', headers: { origin: 'http://localhost:3200' } }),
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-methods')).toBe('GET, HEAD, POST, OPTIONS');
  });

  test('commitment is limited to 20 a minute per client, then resets', async () => {
    let t = 0;
    const { router } = await pair({ now: () => t });
    const req = () =>
      router(
        new Request(`http://api.test/v1/commitment?hunter=${HUNTER}&exploit=${EXPLOIT}&salt=${SALT}`, {
          headers: { 'cf-connecting-ip': '1.2.3.4' },
        }),
      );
    for (let i = 0; i < 20; i++) expect((await req()).status).toBe(200);
    const limited = await req();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    t += 60_000;
    expect((await req()).status).toBe(200);
  });

  test('HEAD has headers and no body; POST is not a route', async () => {
    const { router } = await pair();
    const head = await router(new Request('http://api.test/v1/errors', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    const post = await router(new Request('http://api.test/v1/errors', { method: 'POST' }));
    expect(post.status).toBe(404);
  });
});
