import { describe, expect, test } from 'bun:test';
import { createFetchRouter } from '../src/http/fetch-router.ts';
import { createLogger } from '../src/lib/logger.ts';
import { FakeChain, FakeDeployments, FakeEvents, HUNTER, makeApp, testConfig, TRIPWIRE } from './helpers.ts';

const EXPLOIT = 'CB536TLBYL5YUQDQY2KTDVIJYSIG7K6REHSR3PF2C6BBXY3M7SLWWBO5';
const SALT = 'ab'.repeat(32);

async function pair(opts: { file?: Record<string, unknown> | null; up?: boolean; now?: () => number } = {}) {
  const chain = new FakeChain();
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
  const { app } = await makeApp({ chain, events, deployments });
  const router = createFetchRouter({
    chain,
    events,
    alerts: events,
    db: events,
    deployments,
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
    expect(pre.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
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
