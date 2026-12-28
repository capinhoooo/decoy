import { describe, expect, test } from 'bun:test';
import { Networks, Transaction, TransactionBuilder, scValToNative, xdr } from '@stellar/stellar-sdk';
import zkProofs from '../../proofs/zk.json';
import { buildApp } from '../src/app.ts';
import { createFetchRouter } from '../src/http/fetch-router.ts';
import { createLogger } from '../src/lib/logger.ts';
import { PublicError } from '../src/lib/errors.ts';
import { FakeChain, FakeDeployments, FakeEvents, FakeRelay, FakeZk, capturingLogger, contractId, makeApp, testConfig } from './helpers.ts';

const HASH = zkProofs.wasm.exploit_demo;
const EXPLOIT = zkProofs.contracts.exploit;
const ORIGIN = 'http://localhost:3200';

function recorded() {
  const t = zkProofs.transactions.find((x) => x.label === 'claim_anon')!;
  const tx = TransactionBuilder.fromXDR(t.envelopeXdr, Networks.TESTNET) as Transaction;
  const args = (tx.operations[0] as unknown as { func: { invokeContract: xdr.InvokeContractArgs } }).func.invokeContract.args;
  const pi = Buffer.from(scValToNative(args[1]!) as Uint8Array);
  return {
    proof: Buffer.from(scValToNative(args[0]!) as Uint8Array).toString('base64'),
    publicInputs: pi.toString('hex'),
    fields: Array.from({ length: 6 }, (_, i) => `0x${pi.subarray(i * 32, (i + 1) * 32).toString('hex')}`),
    recipient: String(scValToNative(args[2]!)),
    wasmHash: HASH,
  };
}
const CLAIM = recorded();
const claimBody = { proof: CLAIM.proof, publicInputs: CLAIM.publicInputs, recipient: CLAIM.recipient, wasmHash: CLAIM.wasmHash };
const WASM = Buffer.concat([Buffer.from('0061736d01000000', 'hex'), Buffer.alloc(32, 7)]).toString('base64');

async function pair(relay = new FakeRelay(), now?: () => number) {
  const { app } = await makeApp({ relay });
  const events = new FakeEvents();
  const router = createFetchRouter({
    chain: new FakeChain(),
    events,
    alerts: events,
    db: events,
    deployments: new FakeDeployments(),
    zk: new FakeZk(),
    relay,
    corsOrigins: testConfig.corsOrigins,
    rateLimitMax: testConfig.rateLimitMax,
    log: createLogger('silent'),
    now,
  });
  return { app, router, relay };
}

interface Case {
  name: string;
  path: string;
  body: string;
  type?: string;
}

const json = (v: unknown) => JSON.stringify(v);
const CASES: Case[] = [
  { name: 'announce', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH }) },
  { name: 'announce, charset param', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH }), type: 'application/json; charset=utf-8' },
  { name: 'announce, uppercase hash', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH.toUpperCase() }) },
  { name: 'announce, 0x hash', path: '/v1/zk/relay/announce', body: json({ wasmHash: `0x${HASH.slice(2)}` }) },
  { name: 'announce, short hash', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH.slice(1) }) },
  { name: 'announce, number', path: '/v1/zk/relay/announce', body: json({ wasmHash: 1 }) },
  { name: 'announce, hash in an array', path: '/v1/zk/relay/announce', body: json({ wasmHash: [HASH] }) },
  { name: 'announce, extra field', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH, claimer: contractId(1) }) },
  { name: 'announce, missing field', path: '/v1/zk/relay/announce', body: json({}) },
  { name: 'announce, array body', path: '/v1/zk/relay/announce', body: json([HASH]) },
  { name: 'announce, text/plain', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH }), type: 'text/plain' },
  { name: 'announce, form', path: '/v1/zk/relay/announce', body: `wasmHash=${HASH}`, type: 'application/x-www-form-urlencoded' },
  { name: 'announce, invalid JSON', path: '/v1/zk/relay/announce', body: '{"wasmHash":' },
  { name: 'announce, empty body', path: '/v1/zk/relay/announce', body: '' },
  { name: 'announce, __proto__', path: '/v1/zk/relay/announce', body: `{"wasmHash":"${HASH}","__proto__":{"x":1}}` },
  { name: 'announce, constructor.prototype', path: '/v1/zk/relay/announce', body: `{"wasmHash":"${HASH}","constructor":{"prototype":{"x":1}}}` },
  { name: 'announce, over 16 KiB', path: '/v1/zk/relay/announce', body: json({ wasmHash: HASH, pad: 'x'.repeat(17_000) }) },
  { name: 'upload', path: '/v1/zk/relay/upload', body: json({ wasm: WASM }) },
  { name: 'upload, 60 KiB is under the route limit', path: '/v1/zk/relay/upload', body: json({ wasm: Buffer.alloc(60 * 1024).toString('base64') }) },
  { name: 'upload, over 64 KiB of Wasm', path: '/v1/zk/relay/upload', body: json({ wasm: Buffer.alloc(64 * 1024 + 3).toString('base64') }) },
  { name: 'upload, over the body limit', path: '/v1/zk/relay/upload', body: json({ wasm: 'A'.repeat(100 * 1024) }) },
  { name: 'upload, not base64', path: '/v1/zk/relay/upload', body: json({ wasm: 'not base64!!' }) },
  { name: 'upload, unpadded base64', path: '/v1/zk/relay/upload', body: json({ wasm: WASM.replace(/=+$/, '') + 'A' }) },
  { name: 'deploy', path: '/v1/zk/relay/deploy', body: json({ wasmHash: HASH }) },
  { name: 'deploy, bad hash', path: '/v1/zk/relay/deploy', body: json({ wasmHash: 'zz' }) },
  { name: 'fund', path: '/v1/zk/relay/fund', body: json({ exploit: EXPLOIT }) },
  { name: 'fund, account not contract', path: '/v1/zk/relay/fund', body: json({ exploit: CLAIM.recipient }) },
  { name: 'fund, bad checksum', path: '/v1/zk/relay/fund', body: json({ exploit: `${EXPLOIT.slice(0, -1)}A` }) },
  { name: 'claim, hex inputs', path: '/v1/zk/relay/claim', body: json(claimBody) },
  { name: 'claim, bb.js field array', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: CLAIM.fields }) },
  { name: 'claim, 0x hex inputs', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: `0x${CLAIM.publicInputs}` }) },
  { name: 'claim, 5 fields', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: CLAIM.fields.slice(1) }) },
  { name: 'claim, 7 fields', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: [...CLAIM.fields, CLAIM.fields[0]] }) },
  { name: 'claim, short field', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: [CLAIM.fields[0]!.slice(0, -2), ...CLAIM.fields.slice(1)] }) },
  { name: 'claim, inputs too short', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: CLAIM.publicInputs.slice(64) }) },
  { name: 'claim, proof one byte short', path: '/v1/zk/relay/claim', body: json({ ...claimBody, proof: Buffer.alloc(7615).toString('base64') }) },
  { name: 'claim, proof not canonical base64', path: '/v1/zk/relay/claim', body: json({ ...claimBody, proof: `${CLAIM.proof.slice(0, -2)}B=` }) },
  { name: 'claim, recipient checksum', path: '/v1/zk/relay/claim', body: json({ ...claimBody, recipient: `${CLAIM.recipient.slice(0, -1)}A` }) },
  { name: 'claim, muxed recipient', path: '/v1/zk/relay/claim', body: json({ ...claimBody, recipient: `M${CLAIM.recipient.slice(1)}` }) },
  { name: 'claim, missing wasmHash', path: '/v1/zk/relay/claim', body: json({ proof: claimBody.proof, publicInputs: claimBody.publicInputs, recipient: claimBody.recipient }) },
  { name: 'claim, claimer chosen by caller', path: '/v1/zk/relay/claim', body: json({ ...claimBody, claimer: contractId(9) }) },
  { name: 'unknown relay route', path: '/v1/zk/relay/commit', body: json({ wasmHash: HASH }) },
];

const post = (c: Case, ip = '198.51.100.1') => ({
  method: 'POST' as const,
  url: c.path,
  payload: c.body,
  headers: { 'content-type': c.type ?? 'application/json' },
  remoteAddress: ip,
});
const req = (c: Case, ip = '198.51.100.1') =>
  new Request(`http://api.test${c.path}`, {
    method: 'POST',
    body: c.body,
    headers: { 'content-type': c.type ?? 'application/json', 'cf-connecting-ip': ip },
  });

describe('relay routes: Fastify and the Worker router answer alike', () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const { app, router } = await pair();
      const f = await app.inject(post(c));
      const w = await router(req(c));
      expect(w.status).toBe(f.statusCode);
      expect(await w.json()).toEqual(f.json());
      expect(w.headers.get('cache-control')).toBe((f.headers['cache-control'] as string) ?? null);
      expect(w.headers.get('content-security-policy')).toBe(f.headers['content-security-policy'] as string);
    });
  }

  test('the expected statuses: valid bodies reach the relayer, everything else is refused first', async () => {
    const { app, relay } = await pair();
    const status: Record<string, number> = {};
    // One client per case, so the 6 a minute limit does not decide the status.
    for (const [i, c] of CASES.entries()) status[c.name] = (await app.inject(post(c, `198.51.100.${i + 10}`))).statusCode;
    for (const ok of ['announce', 'announce, charset param', 'upload', 'deploy', 'fund', 'claim, hex inputs', 'claim, bb.js field array', 'claim, 0x hex inputs']) {
      expect(status[ok]).toBe(200);
    }
    expect(status['announce, text/plain']).toBe(415);
    expect(status['announce, form']).toBe(415);
    expect(status['announce, over 16 KiB']).toBe(413);
    expect(status['upload, over the body limit']).toBe(413);
    expect(status['unknown relay route']).toBe(404);
    for (const bad of CASES.map((c) => c.name).filter((n) => /,/.test(n) && !/charset|60 KiB|bb\.js|hex inputs/.test(n))) {
      expect([bad, [400, 413, 415].includes(status[bad]!)]).toEqual([bad, true]);
    }
    // 60 KiB of base64 zeros is not a Wasm module: the schema passes it and the relayer judges it.
    expect(status['upload, 60 KiB is under the route limit']).toBe(200);
    expect(relay.calls.map(([n]) => n)).toEqual(['announce', 'announce', 'upload', 'upload', 'deploy', 'fund', 'claim', 'claim', 'claim']);
  });

  test('the claim reaches the relayer as the exact bytes, whichever input form was used', async () => {
    const { app, relay } = await pair();
    await app.inject(post({ name: '', path: '/v1/zk/relay/claim', body: json(claimBody) }));
    await app.inject(post({ name: '', path: '/v1/zk/relay/claim', body: json({ ...claimBody, publicInputs: CLAIM.fields }) }));
    const [a, b] = relay.calls.map(([, x]) => x as { proof: Uint8Array; publicInputs: Uint8Array; recipient: string; wasmHash: string });
    expect(Buffer.from(a!.proof).toString('base64')).toBe(CLAIM.proof);
    expect(Buffer.from(a!.publicInputs).toString('hex')).toBe(CLAIM.publicInputs);
    expect(Buffer.from(b!.publicInputs).equals(Buffer.from(a!.publicInputs))).toBe(true);
    expect([a!.recipient, a!.wasmHash]).toEqual([CLAIM.recipient, HASH]);
  });

  test('a tx still in flight is a 202 with status PENDING on both stacks', async () => {
    const relay = new FakeRelay();
    relay.pending = true;
    const { app, router } = await pair(relay);
    const c = CASES[0]!;
    const f = await app.inject(post(c));
    const w = await router(req(c));
    expect([f.statusCode, w.status]).toEqual([202, 202]);
    expect(f.json()).toMatchObject({ status: 'PENDING', ledger: null });
    expect(await w.json()).toEqual(f.json());
  });

  test('relayer errors keep their status, code and message, with no stack', async () => {
    const relay = new FakeRelay();
    relay.failWith = new PublicError(409, 'ZK_NULLIFIER_USED', 'this note has already claimed (#308)');
    const { app, router } = await pair(relay);
    const c = CASES.find((x) => x.name === 'claim, hex inputs')!;
    const f = await app.inject(post(c));
    expect(f.statusCode).toBe(409);
    expect(f.json()).toEqual({ statusCode: 409, code: 'ZK_NULLIFIER_USED', message: 'this note has already claimed (#308)' });
    expect(await (await router(req(c))).json()).toEqual(f.json());
    relay.failWith = new Error('secret internals');
    const g = await app.inject(post(c));
    expect(g.json()).toEqual({ statusCode: 500, code: 'INTERNAL', message: 'Internal Server Error' });
    expect(await (await router(req(c))).json()).toEqual(g.json());
  });
});

describe('relay routes: off without a relayer key', () => {
  test('every relay route is 404 NOT_ENABLED on both stacks', async () => {
    const relay = new FakeRelay();
    relay.enabled = false;
    const { app, router } = await pair(relay);
    for (const name of ['announce', 'upload', 'deploy', 'fund', 'claim, hex inputs']) {
      const c = CASES.find((x) => x.name === name)!;
      const f = await app.inject(post(c));
      expect(f.statusCode).toBe(404);
      expect(f.json()).toEqual({ statusCode: 404, code: 'NOT_ENABLED', message: 'The ZK relayer is not enabled on this API' });
      expect(await (await router(req(c))).json()).toEqual(f.json());
    }
  });

  test('GET on a relay route is not a route', async () => {
    const { app, router } = await pair();
    const f = await app.inject({ url: '/v1/zk/relay/announce' });
    const w = await router(new Request('http://api.test/v1/zk/relay/announce'));
    expect([f.statusCode, w.status]).toEqual([404, 404]);
  });
});

describe('relay routes: rate limit', () => {
  test('6 a minute per client on each relay route, on both stacks; other routes and clients are unaffected', async () => {
    let t = 0;
    const { app, router } = await pair(new FakeRelay(), () => t);
    const announce = CASES[0]!;
    const deploy = CASES.find((c) => c.name === 'deploy')!;
    for (let i = 0; i < 6; i++) {
      expect((await app.inject(post(announce))).statusCode).toBe(200);
      expect((await router(req(announce))).status).toBe(200);
    }
    const f = await app.inject(post(announce));
    const w = await router(req(announce));
    expect([f.statusCode, w.status]).toEqual([429, 429]);
    expect(w.headers.get('retry-after')).toBe('60');
    expect(f.headers['x-ratelimit-limit']).toBe('6');
    expect(w.headers.get('x-ratelimit-limit')).toBe('6');
    expect((await app.inject(post(deploy))).statusCode).toBe(200);
    expect((await router(req(deploy))).status).toBe(200);
    expect((await app.inject(post(announce, '198.51.100.2'))).statusCode).toBe(200);
    expect((await router(req(announce, '198.51.100.2'))).status).toBe(200);
    t += 60_000;
    expect((await router(req(announce))).status).toBe(200);
  });
});

describe('relay routes: CORS', () => {
  test('a preflight from the web origin allows POST and the content-type header on both stacks', async () => {
    const { app, router } = await pair();
    const headers = {
      origin: ORIGIN,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    };
    const f = await app.inject({ method: 'OPTIONS', url: '/v1/zk/relay/claim', headers });
    const w = await router(new Request('http://api.test/v1/zk/relay/claim', { method: 'OPTIONS', headers }));
    expect([f.statusCode, w.status]).toEqual([204, 204]);
    for (const h of ['access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers']) {
      expect(w.headers.get(h)).toBe(f.headers[h] as string);
    }
    expect(w.headers.get('access-control-allow-methods')).toContain('POST');
    const evil = await router(
      new Request('http://api.test/v1/zk/relay/claim', { method: 'OPTIONS', headers: { ...headers, origin: 'https://evil.test' } }),
    );
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('GET /v1/zk/tx/:hash', () => {
  const paths = [`/v1/zk/tx/${'ab'.repeat(32)}`, `/v1/zk/tx/${'AB'.repeat(32)}`, `/v1/zk/tx/${'ab'.repeat(31)}`, '/v1/zk/tx/', `/v1/zk/tx/${'ab'.repeat(32)}/x`];
  for (const path of paths) {
    test(path.slice(0, 30), async () => {
      const { app, router } = await pair();
      const f = await app.inject({ url: path });
      const w = await router(new Request(`http://api.test${path}`));
      expect(w.status).toBe(f.statusCode);
      const fb = f.json() as Record<string, unknown>;
      const wb = (await w.json()) as Record<string, unknown>;
      if (f.statusCode === 400) expect(wb.code).toBe(fb.code);
      else expect(wb).toEqual(fb);
      expect(w.headers.get('cache-control')).toBe((f.headers['cache-control'] as string) ?? null);
    });
  }
});

describe('relay routes stay out of the access log', () => {
  test('no log line carries the Wasm hash, the recipient or the proof', async () => {
    const { log, lines } = capturingLogger();
    log.level = 'info';
    const events = new FakeEvents();
    const relay = new FakeRelay();
    const app = await buildApp({
      config: testConfig,
      logger: log,
      chain: new FakeChain(),
      events,
      alerts: events,
      db: events,
      deployments: new FakeDeployments(),
      zk: new FakeZk(),
      relay,
    });
    for (const name of ['announce', 'claim, hex inputs', 'claim, 5 fields']) await app.inject(post(CASES.find((c) => c.name === name)!, '203.0.113.9'));
    await app.inject({ url: `/v1/zk/tx/${'cd'.repeat(32)}`, remoteAddress: '203.0.113.9' });
    await app.inject({ url: '/v1/zk', remoteAddress: '203.0.113.9' });
    await app.close();
    const dump = JSON.stringify(lines);
    for (const s of [HASH, CLAIM.recipient, CLAIM.proof.slice(0, 40), 'cd'.repeat(32)]) expect(dump).not.toContain(s);
    expect(lines.some((l) => (l.req as { url?: string } | undefined)?.url === '/v1/zk')).toBe(true);
  });
});
