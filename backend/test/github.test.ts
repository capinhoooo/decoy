import { beforeAll, describe, expect, test } from 'bun:test';
import { contract } from '@stellar/stellar-sdk';
import live from './fixtures/live-events.json';
import spec from './fixtures/tripwire-spec.json';
import { ConfigError, loadConfig } from '../src/config.ts';
import { GITHUB_API_VERSION, GithubClient, GithubError, type FiledReport, type ReportInput } from '../src/github/client.ts';
import { JWT_BACKDATE_SEC, JWT_TTL_SEC, appJwt, importAppKey, pkcs8Problem } from '../src/github/jwt.ts';
import { buildReport, sevenDecimals } from '../src/github/report.ts';
import { GithubReporter, backoffMs, type ReportRow, type ReportStore } from '../src/github/reporter.ts';
import type { PrismaClient } from '../src/lib/prisma.ts';
import { decodeEvent, rawEventFrom, type DecodedEvent } from '../src/lib/stellar/events.ts';
import { createRuntime } from '../src/runtime.ts';
import { FakeDeployments, HUNTER, capturingLogger, contractId } from './helpers.ts';

const TW = live.tripwire;
const decoded = live.events.map((e) => decodeEvent(rawEventFrom(e), TW, new contract.Spec(spec.spec)));
const claimed = decoded.find((e) => e.kind === 'claimed')!;
const CLAIM_TX = claimed.txHash;
const txEvents = decoded.filter((e) => e.txHash === CLAIM_TX);
const WASM = 'ab'.repeat(32);
const base = { DATABASE_URL: 'postgresql://decoy:decoy@localhost:5433/decoy' };

let PEM = '';
let PUBLIC: CryptoKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  PEM = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
  PUBLIC = pair.publicKey;
});

const b64urlJson = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;

describe('buildReport', () => {
  const r = buildReport({ claimed, txEvents, exploitWasm: WASM, isTestnet: true });

  test('carries every claim fact, as code spans', () => {
    const d = claimed.data;
    for (const v of [CLAIM_TX, d.exploit, d.decoy, d.hunter, TW, WASM, String(claimed.ledger)]) {
      expect(r.description).toContain(`\`${String(v)}\``);
    }
    expect(r.description).toContain('`1000000000` base units of the bounty token (100 at 7 decimals)');
    const frozen = txEvents.find((e) => e.kind === 'fleet_frozen')!;
    expect(r.description).toContain(`\`${String(frozen.data.frozen_hash)}\``);
    expect(r.description).toContain(claimed.ts.toISOString());
  });

  test('links to Stellar Lab and stellar.expert testnet', () => {
    expect(r.description).toContain(
      `https://lab.stellar.org/transaction/dashboard?$=network$id=testnet&label=Testnet&horizonUrl=https:////horizon-testnet.stellar.org&rpcUrl=https:////soroban-testnet.stellar.org&passphrase=Test%20SDF%20Network%20/;%20September%202015;&txDashboard$transactionHash=${CLAIM_TX};;`,
    );
    expect(r.description).toContain(`https://stellar.expert/explorer/testnet/tx/${CLAIM_TX}`);
    expect(r.description).toContain(`https://stellar.expert/explorer/testnet/contract/${String(claimed.data.exploit)}`);
    expect(r.description).toContain(`https://stellar.expert/explorer/testnet/account/${String(claimed.data.hunter)}`);
  });

  test('lists the claim tx events and how to reproduce', () => {
    expect(r.description).toMatch(/1\. `fleet_frozen` from `C[A-Z0-9]{55}` \(tripwire\)/);
    expect(r.description).toMatch(/`claimed` from `C[A-Z0-9]{55}` \(tripwire\)/);
    expect(r.description).toContain('bun run verify');
    expect(r.description).toContain(`--id ${String(claimed.data.exploit)} --network testnet --send=no -- run --target POOL_ID`);
  });

  test('summary is short and names exploit, decoy and tx', () => {
    expect(r.summary).toBe(`Decoy bounty claimed: exploit CAMZ…5SQG broke decoy pool CBGC…OGHZ (tx ${CLAIM_TX.slice(0, 8)})`);
    expect(r.summary.length).toBeLessThan(120);
  });

  test('hostile on-chain strings never reach the Markdown', () => {
    const hostile: DecodedEvent = {
      ...claimed,
      data: {
        exploit: '[pwn](javascript:alert(1))',
        decoy: `${String(claimed.data.decoy)}<script>`,
        hunter: '<img src=x onerror=alert(1)>',
        bounty: '1e9',
        paid_to: 'G` | injected |',
        paid_to_id: '7)](https://evil.example',
      },
    };
    const evil = { ...txEvents[0]!, kind: '<b>x</b>', contract: '![x](https://evil.example/p.png)' };
    const out = buildReport({ claimed: hostile, txEvents: [evil], exploitWasm: 'ZZ', isTestnet: true });
    const all = `${out.summary}\n${out.description}`;
    for (const bad of ['<', 'javascript:', 'evil.example', 'injected', '1e9']) expect(all).not.toContain(bad);
    expect(out.description.match(/invalid value omitted/g)!.length).toBeGreaterThanOrEqual(7);
    expect(out.summary).toContain('exploit unknown broke decoy pool unknown');
  });

  test('refuses a claim whose tx hash is not hex', () => {
    expect(() => buildReport({ claimed: { ...claimed, txHash: 'abc)' }, txEvents, exploitWasm: null, isTestnet: true })).toThrow();
  });

  test('muxed payout id, missing wasm and the public network', () => {
    const muxed = { ...claimed, data: { ...claimed.data, paid_to: HUNTER, paid_to_id: '2026' } };
    const out = buildReport({ claimed: muxed, txEvents: [], exploitWasm: null, isTestnet: false });
    expect(out.description).toContain(`\`${HUNTER}\` (muxed id \`2026\`)`);
    expect(out.description).toContain('| Exploit Wasm hash | _not available_ |');
    expect(out.description).toContain('stellar.expert/explorer/public/tx/');
    expect(out.description).toContain('[transaction dashboard](https://lab.stellar.org/transaction/dashboard)');
    expect(out.description).toContain('_none indexed_');
  });

  test('sevenDecimals', () => {
    expect(sevenDecimals('1000000000')).toBe('100');
    expect(sevenDecimals('12345678')).toBe('1.2345678');
    expect(sevenDecimals('5')).toBe('0.0000005');
  });
});

describe('App JWT', () => {
  test('RS256 with iat backdated 60 s, exp under 10 min, iss; signature verifies', async () => {
    const now = 1_800_000_000;
    const jwt = await appJwt(await importAppKey(PEM), 'Iv23liTestClient', now);
    const [h, p, s] = jwt.split('.') as [string, string, string];
    expect(b64urlJson(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = b64urlJson(p);
    expect(claims).toEqual({ iat: now - JWT_BACKDATE_SEC, exp: now + JWT_TTL_SEC, iss: 'Iv23liTestClient' });
    expect((claims.exp as number) - now).toBeLessThanOrEqual(600);
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      PUBLIC,
      Buffer.from(s, 'base64url'),
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
  });

  test('a numeric App ID is sent as a number', async () => {
    const jwt = await appJwt(await importAppKey(PEM), '123456', 1_800_000_000);
    expect(b64urlJson(jwt.split('.')[1]!).iss).toBe(123456);
  });

  test('pkcs8Problem flags PKCS#1 and junk without echoing the key', () => {
    expect(pkcs8Problem(PEM)).toBeNull();
    const pkcs1 = '-----BEGIN RSA PRIVATE KEY-----\nSECRETBODY\n-----END RSA PRIVATE KEY-----';
    expect(pkcs8Problem(pkcs1)).toContain('openssl pkcs8 -topk8 -nocrypt');
    expect(pkcs8Problem(pkcs1)).not.toContain('SECRETBODY');
    expect(pkcs8Problem('hello')).toContain('PKCS#8');
  });
});

type Seen = { url: string; method: string; headers: Record<string, string>; body: unknown; redirect?: string };

/** fetch stub answering the three GitHub calls in order, or with per-path overrides. */
function githubFake(over: Record<string, () => Response | Promise<Response>> = {}) {
  const seen: Seen[] = [];
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const path = new URL(u).pathname;
    seen.push({
      url: u,
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
      redirect: init?.redirect,
    });
    const key = Object.keys(over).find((k) => path.endsWith(k));
    if (key) return over[key]!();
    if (path.endsWith('/installation')) return json(200, { id: 42 });
    if (path.endsWith('/access_tokens')) return json(201, { token: 'ghs_SECRET_TOKEN_1', expires_at: new Date(clock.t + 3_600_000).toISOString() });
    if (path.endsWith('/security-advisories/reports')) {
      return json(201, { ghsa_id: 'GHSA-abcd-efgh-2345', html_url: 'https://github.com/acme/pool/security/advisories/GHSA-abcd-efgh-2345' });
    }
    return json(404, { message: 'Not Found' });
  }) as typeof fetch;
  return { seen, impl, json };
}

const clock = { t: Date.parse('2026-12-28T00:00:00Z') };
const sleeps: number[] = [];
const fakeSleep = async (ms: number) => {
  sleeps.push(ms);
  clock.t += ms;
};
const report: ReportInput = { summary: 'S', description: 'D', severity: 'critical' };
const client = (fetchImpl: typeof fetch) =>
  new GithubClient({ appId: 'Iv23liTestClient', privateKey: PEM, owner: 'acme', repo: 'pool' }, fetchImpl, () => clock.t, fakeSleep);

describe('GithubClient', () => {
  test('installation lookup, repo-narrowed token, then the private report', async () => {
    const gh = githubFake();
    const filed = await client(gh.impl).createReport(report);
    expect(filed).toEqual({ ghsaId: 'GHSA-abcd-efgh-2345', htmlUrl: 'https://github.com/acme/pool/security/advisories/GHSA-abcd-efgh-2345' });
    expect(gh.seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET https://api.github.com/repos/acme/pool/installation',
      'POST https://api.github.com/app/installations/42/access_tokens',
      'POST https://api.github.com/repos/acme/pool/security-advisories/reports',
    ]);
    for (const s of gh.seen) {
      expect(s.headers['x-github-api-version']).toBe(GITHUB_API_VERSION);
      expect(s.headers.accept).toBe('application/vnd.github+json');
      expect(s.headers['user-agent']).toBe('decoy-backend');
      expect(s.redirect).toBe('manual');
    }
    const [inst, tok, rep] = gh.seen as [Seen, Seen, Seen];
    expect(inst.headers.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(tok.headers.authorization).toBe(inst.headers.authorization);
    expect(tok.body).toEqual({ repositories: ['pool'] });
    expect(rep.headers.authorization).toBe('Bearer ghs_SECRET_TOKEN_1');
    expect(rep.body).toEqual({ summary: 'S', description: 'D', severity: 'critical' });
  });

  test('reuses the token until near expiry and spaces POSTs at least 1 s apart', async () => {
    const gh = githubFake();
    const c = client(gh.impl);
    sleeps.length = 0;
    await c.createReport(report);
    await c.createReport(report);
    expect(gh.seen.filter((s) => s.url.endsWith('/access_tokens'))).toHaveLength(1);
    expect(gh.seen.filter((s) => s.url.endsWith('/installation'))).toHaveLength(1);
    // Fixed clock: every POST after the first waits the full second.
    expect(sleeps).toEqual([1000, 1000]);
    clock.t += 56 * 60_000;
    await c.createReport(report);
    expect(gh.seen.filter((s) => s.url.endsWith('/access_tokens'))).toHaveLength(2);
    expect(gh.seen.filter((s) => s.url.endsWith('/installation'))).toHaveLength(1);
  });

  test('a 422 is a definite failure carrying GitHub message', async () => {
    const gh = githubFake();
    const c = client(githubFake({ '/reports': () => gh.json(422, { message: 'Validation Failed', errors: ['spammed'] }) }).impl);
    const err = (await c.createReport(report).catch((e: unknown) => e)) as GithubError;
    expect(err).toBeInstanceOf(GithubError);
    expect(err.status).toBe(422);
    expect(err.ambiguous).toBe(false);
    expect(err.message).toContain('Validation Failed');
  });

  test('secondary rate limits pass retry-after through', async () => {
    const gh = githubFake();
    const c = client(githubFake({ '/reports': () => gh.json(403, { message: 'rate limited' }, { 'retry-after': '120' }) }).impl);
    const err = (await c.createReport(report).catch((e: unknown) => e)) as GithubError;
    expect(err.retryAfterSec).toBe(120);
    expect(err.ambiguous).toBe(false);
  });

  test('a 5xx or a dropped connection on the create call is ambiguous; on the token call it is not', async () => {
    const gh = githubFake();
    const e502 = (await client(githubFake({ '/reports': () => gh.json(502, {}) }).impl)
      .createReport(report)
      .catch((e: unknown) => e)) as GithubError;
    expect(e502.ambiguous).toBe(true);
    const drop = () => {
      throw new TypeError('connection reset');
    };
    const eDrop = (await client(githubFake({ '/reports': drop }).impl).createReport(report).catch((e: unknown) => e)) as GithubError;
    expect(eDrop.ambiguous).toBe(true);
    const eTok = (await client(githubFake({ '/access_tokens': drop }).impl).createReport(report).catch((e: unknown) => e)) as GithubError;
    expect(eTok.ambiguous).toBe(false);
  });

  test('a redirect is refused and names the repo setting', async () => {
    const c = client(githubFake({ '/installation': () => new Response(null, { status: 301, headers: { location: 'https://api.github.com/repositories/1' } }) }).impl);
    const err = (await c.createReport(report).catch((e: unknown) => e)) as GithubError;
    expect(err.message).toContain('GITHUB_REPORT_REPO');
    expect(err.ambiguous).toBe(false);
  });

  test('a 404 on the token call forgets the installation id', async () => {
    let fail = true;
    const gh = githubFake();
    const fake = githubFake({
      '/access_tokens': () =>
        fail ? gh.json(404, { message: 'Not Found' }) : gh.json(201, { token: 'ghs_2', expires_at: new Date(clock.t + 3_600_000).toISOString() }),
    });
    const c = client(fake.impl);
    await c.createReport(report).catch(() => null);
    fail = false;
    await c.createReport(report);
    expect(fake.seen.filter((s) => s.url.endsWith('/installation'))).toHaveLength(2);
  });
});

/** In-memory ReportStore with the same conditional transitions as the Prisma one. */
class FakeReportStore implements ReportStore {
  events: DecodedEvent[] = [];
  rows = new Map<string, ReportRow & { ghsaId: string | null; lastError: string | null; updatedAt: Date }>();
  constructor(private readonly now: () => number) {}
  failNext = false;
  private guard() {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('db down');
    }
  }
  async recentClaims(tripwire: string, since: Date, limit: number) {
    this.guard();
    return this.events
      .filter((e) => e.tripwire === tripwire && e.contract === tripwire && e.kind === 'claimed' && e.ts >= since)
      .slice(0, limit);
  }
  async enqueue(rows: { claimTx: string; tripwire: string; eventId: string }[]) {
    let n = 0;
    for (const r of rows) {
      if (this.rows.has(r.claimTx)) continue;
      const at = new Date(this.now());
      this.rows.set(r.claimTx, { ...r, status: 'pending', attempts: 0, nextAttemptAt: at, ghsaId: null, lastError: null, updatedAt: at });
      n++;
    }
    return n;
  }
  async due(now: Date, limit: number, tripwire: string) {
    return [...this.rows.values()]
      .filter((r) => r.status === 'pending' && r.nextAttemptAt <= now && r.tripwire === tripwire)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  private move(claimTx: string, from: string, patch: Partial<ReportRow & { ghsaId: string | null; lastError: string | null }>) {
    const r = this.rows.get(claimTx);
    if (!r || r.status !== from) return false;
    Object.assign(r, patch, { updatedAt: new Date(this.now()) });
    return true;
  }
  async begin(claimTx: string) {
    const r = this.rows.get(claimTx);
    return this.move(claimTx, 'pending', { status: 'sending', attempts: (r?.attempts ?? 0) + 1 });
  }
  async filed(claimTx: string, f: FiledReport) {
    this.move(claimTx, 'sending', { status: 'filed', ghsaId: f.ghsaId, lastError: null });
  }
  async retry(claimTx: string, error: string, next: Date) {
    this.move(claimTx, 'sending', { status: 'pending', lastError: error, nextAttemptAt: next });
  }
  async unknown(claimTx: string, error: string) {
    this.move(claimTx, 'sending', { status: 'unknown', lastError: error });
  }
  async expireSending(before: Date, tripwire: string) {
    const stale = [...this.rows.values()]
      .filter((r) => r.status === 'sending' && r.updatedAt < before && r.tripwire === tripwire)
      .map((r) => r.claimTx);
    for (const id of stale) this.move(id, 'sending', { status: 'unknown', lastError: 'lease expired while sending' });
    return stale;
  }
  async txEvents(tripwire: string, txHash: string) {
    return this.events.filter((e) => e.tripwire === tripwire && e.txHash === txHash);
  }
}

class FakeSender {
  calls: ReportInput[] = [];
  errors: unknown[] = [];
  async createReport(r: ReportInput): Promise<FiledReport> {
    this.calls.push(r);
    const e = this.errors.shift();
    if (e) throw e;
    return { ghsaId: `GHSA-aaaa-bbbb-${String(this.calls.length).padStart(4, '0')}`, htmlUrl: null };
  }
}

function setup(opts: { maxAgeSec?: number; wasmOf?: (id: string) => Promise<string | null>; client?: GithubClient } = {}) {
  const t = { now: claimed.ts.getTime() + 60_000 };
  const now = () => t.now;
  const store = new FakeReportStore(now);
  store.events = [...decoded];
  const sender = new FakeSender();
  const { log, lines } = capturingLogger();
  const deployments = new FakeDeployments({ tripwireId: TW, deployLedger: 1, source: 'proofs' });
  const make = () =>
    new GithubReporter({
      store,
      client: opts.client ?? sender,
      deployments,
      wasmOf: opts.wasmOf ?? (async () => WASM),
      log,
      repo: 'acme/pool',
      severity: 'critical',
      maxAgeSec: opts.maxAgeSec ?? 86_400,
      isTestnet: true,
      now,
    });
  return { t, store, sender, lines, make, reporter: make() };
}

const alerts = (lines: Record<string, unknown>[], id: string) => lines.filter((l) => l.alert === id);

describe('GithubReporter', () => {
  test('files one report per claim tx, across reruns, duplicate events and restarts', async () => {
    const { t, store, sender, reporter, make } = setup();
    await reporter.run();
    expect(sender.calls).toHaveLength(1);
    expect(sender.calls[0]!.severity).toBe('critical');
    expect(sender.calls[0]!.description).toContain(CLAIM_TX);
    expect(sender.calls[0]!.description).toContain(WASM);
    expect(store.rows.get(CLAIM_TX)).toMatchObject({ status: 'filed', ghsaId: 'GHSA-aaaa-bbbb-0001', attempts: 1 });

    // A rewind re-indexes the same claim under another event id.
    store.events.push({ ...claimed, id: `${claimed.id}-again` });
    t.now += 120_000;
    await reporter.run();
    t.now += 120_000;
    await make().run();
    expect(sender.calls).toHaveLength(1);
  });

  test('runs at most once a minute', async () => {
    const { store, sender, reporter } = setup();
    await reporter.run();
    store.rows.clear();
    await reporter.run();
    expect(sender.calls).toHaveLength(1);
  });

  test('ignores claims older than the age window and claimed events not from the tripwire', async () => {
    const old = setup({ maxAgeSec: 30 });
    await old.reporter.run();
    expect(old.sender.calls).toHaveLength(0);
    expect(old.store.rows.size).toBe(0);

    const spoof = setup();
    spoof.store.events = [{ ...claimed, contract: contractId(9) }];
    await spoof.reporter.run();
    expect(spoof.sender.calls).toHaveLength(0);
  });

  test('a definite failure is logged and retried on a later run with backoff', async () => {
    const { t, store, sender, lines, reporter } = setup();
    sender.errors.push(new GithubError('POST /reports returned 422: Validation Failed', 422, false));
    await reporter.run();
    const row = store.rows.get(CLAIM_TX)!;
    expect(row).toMatchObject({ status: 'pending', attempts: 1, lastError: 'POST /reports returned 422: Validation Failed' });
    expect(row.nextAttemptAt.getTime()).toBe(t.now + 60_000);
    expect(alerts(lines, 'GITHUB_REPORT_FAILED')).toHaveLength(1);
    expect(alerts(lines, 'GITHUB_REPORT_FAILED')[0]).toMatchObject({ status: 422, claimTx: CLAIM_TX, attempt: 1 });

    t.now += 61_000;
    await reporter.run();
    expect(sender.calls).toHaveLength(2);
    expect(store.rows.get(CLAIM_TX)).toMatchObject({ status: 'filed', attempts: 2 });
  });

  test('retry-after from GitHub pushes the next attempt out', async () => {
    const { t, store, sender, reporter } = setup();
    sender.errors.push(new GithubError('rate limited', 403, false, 3_600));
    await reporter.run();
    expect(store.rows.get(CLAIM_TX)!.nextAttemptAt.getTime()).toBe(t.now + 3_600_000);
    t.now += 120_000;
    await reporter.run();
    expect(sender.calls).toHaveLength(1);
  });

  test('an ambiguous failure is parked as unknown and never resent', async () => {
    const { t, store, sender, lines, reporter } = setup();
    sender.errors.push(new GithubError('POST /reports failed: TimeoutError', null, true));
    await reporter.run();
    expect(store.rows.get(CLAIM_TX)!.status).toBe('unknown');
    expect(alerts(lines, 'GITHUB_REPORT_UNCONFIRMED')).toHaveLength(1);
    t.now += 7 * 3_600_000;
    await reporter.run();
    expect(sender.calls).toHaveLength(1);
  });

  test('a row left in sending by a dead run expires to unknown, not to a resend', async () => {
    const { t, store, sender, lines, reporter } = setup();
    await store.enqueue([{ claimTx: CLAIM_TX, tripwire: TW, eventId: claimed.id }]);
    await store.begin(CLAIM_TX);
    t.now += 11 * 60_000;
    await reporter.run();
    expect(store.rows.get(CLAIM_TX)!.status).toBe('unknown');
    expect(sender.calls).toHaveLength(0);
    expect(alerts(lines, 'GITHUB_REPORT_UNCONFIRMED')).toHaveLength(1);
  });

  test('a store failure is logged, never thrown, and the next run recovers', async () => {
    const { t, store, sender, lines, reporter } = setup();
    store.failNext = true;
    await reporter.run();
    expect(alerts(lines, 'GITHUB_REPORT_FAILED')).toHaveLength(1);
    t.now += 61_000;
    await reporter.run();
    expect(sender.calls).toHaveLength(1);
  });

  test('an unreadable exploit wasm hash still files the report', async () => {
    const { sender, reporter } = setup({
      wasmOf: async () => {
        throw new Error('rpc down');
      },
    });
    await reporter.run();
    expect(sender.calls[0]!.description).toContain('| Exploit Wasm hash | _not available_ |');
  });

  test('end to end with the real client: logs never carry the token, JWT or key', async () => {
    const gh = githubFake({ '/reports': () => gh.json(401, { message: 'Bad credentials' }) });
    const { t, store, lines, reporter } = setup({ client: client(gh.impl) });
    clock.t = t.now;
    await reporter.run();
    expect(store.rows.get(CLAIM_TX)!.status).toBe('pending');
    const jwt = gh.seen[0]!.headers.authorization!.slice('Bearer '.length);
    const dump = JSON.stringify(lines);
    for (const secret of ['ghs_SECRET_TOKEN_1', jwt, 'PRIVATE KEY', PEM.split('\n')[1]!]) expect(dump).not.toContain(secret);
    expect(dump).toContain('Bad credentials');
  });

  test('rows queued by another deployment on a shared database are left alone', async () => {
    const { t, store, sender, lines, reporter } = setup({ maxAgeSec: 30 });
    const other = contractId(50);
    await store.enqueue([{ claimTx: 'cd'.repeat(32), tripwire: other, eventId: claimed.id }]);
    await store.enqueue([{ claimTx: 'ef'.repeat(32), tripwire: other, eventId: claimed.id }]);
    await store.begin('ef'.repeat(32));
    t.now += 11 * 60_000;
    await reporter.run();
    expect(sender.calls).toHaveLength(0);
    expect(store.rows.get('cd'.repeat(32))).toMatchObject({ status: 'pending', attempts: 0 });
    expect(store.rows.get('ef'.repeat(32))!.status).toBe('sending');
    expect(alerts(lines, 'GITHUB_REPORT_UNCONFIRMED')).toHaveLength(0);
  });

  test('backoff doubles from a minute and caps at six hours', () => {
    expect(backoffMs(1, null)).toBe(60_000);
    expect(backoffMs(3, null)).toBe(240_000);
    expect(backoffMs(30, null)).toBe(6 * 3_600_000);
    expect(backoffMs(1, 600)).toBe(600_000);
  });
});

describe('GitHub config', () => {
  const gh = () => ({ ...base, GITHUB_APP_ID: 'Iv23liTestClient', GITHUB_APP_PRIVATE_KEY: PEM, GITHUB_REPORT_REPO: 'acme/pool' });
  const issues = (env: Record<string, string | undefined>) => {
    try {
      loadConfig(env);
    } catch (err) {
      if (err instanceof ConfigError) return err.issues.join('\n');
      throw err;
    }
    return '';
  };

  test('off by default, and empty strings count as unset', () => {
    expect(loadConfig(base).github).toBeNull();
    expect(loadConfig({ ...base, GITHUB_APP_ID: '', GITHUB_APP_PRIVATE_KEY: '', GITHUB_REPORT_REPO: '' }).github).toBeNull();
  });

  test('all three keys enable it, with defaults', () => {
    expect(loadConfig(gh()).github).toEqual({
      appId: 'Iv23liTestClient',
      privateKey: PEM.trim(),
      owner: 'acme',
      repo: 'pool',
      severity: 'critical',
      maxAgeSec: 86_400,
    });
    // One-line secret stores keep the PEM with literal \n.
    const oneLine = loadConfig({ ...gh(), GITHUB_APP_PRIVATE_KEY: PEM.replace(/\n/g, '\\n') }).github!;
    expect(oneLine.privateKey).toBe(PEM.trim());
  });

  test('a partial setup fails fast naming what is missing', () => {
    const msg = issues({ ...base, GITHUB_APP_ID: '123' });
    expect(msg).toContain('GITHUB_APP_PRIVATE_KEY: required when GITHUB_APP_ID is set');
    expect(msg).toContain('GITHUB_REPORT_REPO: required when GITHUB_APP_ID is set');
  });

  test('rejects PKCS#1 keys without echoing them, and bad repo names', () => {
    const pkcs1 = '-----BEGIN RSA PRIVATE KEY-----\nSECRETBODY\n-----END RSA PRIVATE KEY-----';
    const msg = issues({ ...gh(), GITHUB_APP_PRIVATE_KEY: pkcs1 });
    expect(msg).toContain('openssl pkcs8');
    expect(msg).not.toContain('SECRETBODY');
    for (const repo of ['acme', 'acme/pool/x', '../pool', 'acme/..', 'acme/po ol', 'acme/pool?x=1']) {
      expect(issues({ ...gh(), GITHUB_REPORT_REPO: repo })).toContain('GITHUB_REPORT_REPO must be owner/repo');
    }
    expect(issues({ ...gh(), GITHUB_REPORT_SEVERITY: 'urgent' })).toContain('GITHUB_REPORT_SEVERITY');
  });

  test('the report runs before the ZK claimer pass, so a ZK catch-up cannot starve it', async () => {
    const zkIds = {
      ZK_CLAIMER_ID: contractId(60),
      ZK_TRIPWIRE_ID: contractId(61),
      RPC_URL: 'http://localhost:9',
    };
    const rt = createRuntime(loadConfig({ ...gh(), ...zkIds, LOG_LEVEL: 'silent' }), {
      prisma: {} as PrismaClient,
      deployments: new FakeDeployments(),
      zkProofs: null,
    });
    const order: string[] = [];
    rt.reporter!.run = async () => void order.push('report');
    // The ZK pass reads its cursor first; stop it there.
    (rt.store as unknown as { cursor: (id: string) => Promise<never> }).cursor = async (id) => {
      order.push(id);
      throw new Error('stop');
    };
    await rt.events();
    expect(order).toEqual(['report', `zk-events:${zkIds.ZK_CLAIMER_ID}`]);
  });

  test('the runtime builds a reporter only when configured', () => {
    const deployments = new FakeDeployments();
    const prisma = {} as PrismaClient;
    expect(createRuntime(loadConfig({ ...base, LOG_LEVEL: 'silent' }), { prisma, deployments }).reporter).toBeNull();
    expect(createRuntime(loadConfig({ ...gh(), LOG_LEVEL: 'silent' }), { prisma, deployments }).reporter).toBeInstanceOf(GithubReporter);
  });
});
