import { afterEach, describe, expect, test } from 'bun:test';
import { Address, StrKey, contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { FastifyInstance } from 'fastify';
import fx from './fixtures/zk-claimer-events.json';
import spec from './fixtures/tripwire-spec.json';
import zkProofs from '../../proofs/zk.json';
import { alertsForEvents } from '../src/alerts/rules.ts';
import { ConfigError, loadConfig, type ZkConfig } from '../src/config.ts';
import { PublicError } from '../src/lib/errors.ts';
import { createLogger } from '../src/lib/logger.ts';
import { decodeEvent, rawEventFrom, type DecodedEvent } from '../src/lib/stellar/events.ts';
import type { Soroban } from '../src/lib/stellar/soroban.ts';
import { ContractCallError } from '../src/lib/stellar/errors.ts';
import { ZkEventError, decodeZkEvent, zkEventsKey } from '../src/lib/stellar/zk-events.ts';
import { INSTRUCTION_LIMIT, NO_LIMITS, zkFacts } from '../src/lib/zk-proofs.ts';
import { buildApp } from '../src/app.ts';
import { createFetchRouter } from '../src/http/fetch-router.ts';
import { ZkService, type ZkLeavesView, type ZkView } from '../src/services/zk.ts';
import { cursorBefore } from '../src/workers/events.ts';
import { createZkEventsIndexer, withZkPass, zkCursorId } from '../src/workers/zk-events.ts';
import {
  FakeChain,
  FakeDeployments,
  FakeEvents,
  FakeRelay,
  FakeStore,
  FakeZk,
  HUNTER,
  TRIPWIRE,
  capturingLogger,
  makeApp,
  testConfig,
} from './helpers.ts';

const silent = createLogger('silent');
const CLAIMER = fx.claimer;
const ZK_TRIPWIRE = fx.tripwire;
const SPENT = zkProofs.zk.nullifierHash;
const UNSPENT = '11'.repeat(32);
const ZK: ZkConfig = { claimerId: CLAIMER, tripwireId: ZK_TRIPWIRE, startLedger: null, relay: null };
const KEY = zkEventsKey(CLAIMER);

type Raw = (typeof fx.events)[number];
const raw = (e: Raw) => rawEventFrom(e);
const decodeAll = () => fx.events.map((e) => decodeZkEvent(raw(e), CLAIMER));

/** A real event with its value or topic replaced, for the refusal cases. */
const tamper = (i: number, patch: Partial<{ topic: xdr.ScVal[]; value: xdr.ScVal; contractId: string; txHash: string; id: string }>) => ({
  ...raw(fx.events[i]!),
  ...patch,
});
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
const b32 = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));
const claimedMap = (over: Record<string, xdr.ScVal | null> = {}) => {
  const base: Record<string, xdr.ScVal> = {
    nullifier_hash: b32(SPENT),
    recipient: new Address(zkProofs.zk.recipient).toScVal(),
    wasm_hash: b32(zkProofs.wasm.exploit_demo),
  };
  const fields = Object.entries({ ...base, ...over }).filter((e): e is [string, xdr.ScVal] => e[1] !== null);
  return xdr.ScVal.scvMap(fields.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => entry(k, v)));
};

describe('decodeZkEvent on real testnet claimer events', () => {
  const decoded = decodeAll();

  test('kinds are the snake case struct names the claimer emits', () => {
    expect(decoded.map((e) => e.kind)).toEqual(['committed', 'committed', 'committed', 'announced', 'anon_claimed']);
  });

  test('committed: hex leaf and root, u32 index; the last root is the recorded one', () => {
    expect(decoded.slice(0, 3).map((e) => e.data.index)).toEqual([0, 1, 2]);
    expect(decoded[1]!.data).toEqual({
      index: 1,
      leaf: '087d0a0462a6b20f7bd3212b1d637d92d4cd69087ad89e77dcb295ebceb4c22b',
      root: '1389036d94cf9f5ed3f04643247ba75073260466eb38cd1c6611ce5a82fdb352',
    });
    expect(decoded[2]!.data.root).toBe(zkProofs.zk.root);
    expect(decoded[1]!.txHash).toBe(zkProofs.zk.hunterCommitTx);
  });

  test('announced: wasm hash, exploit contract and ledger', () => {
    expect(decoded[3]!.data).toEqual({
      wasm_hash: zkProofs.wasm.exploit_demo,
      exploit: zkProofs.contracts.exploit,
      ledger: 6482341,
    });
    expect(decoded[3]!.txHash).toBe(zkProofs.zk.announceTx);
  });

  test('anon_claimed: the recorded nullifier, recipient and wasm hash', () => {
    const c = decoded[4]!;
    expect(c.data).toEqual({
      nullifier_hash: SPENT,
      recipient: zkProofs.zk.recipient,
      wasm_hash: zkProofs.wasm.exploit_demo,
    });
    expect(c.txHash).toBe(zkProofs.zk.claimTx);
    expect(c.ledger).toBe(6482347);
    expect(c.ts.toISOString()).toBe('2026-12-28T05:23:16.000Z');
  });

  test('rows are keyed zk:<claimer>, which is never a tripwire strkey', () => {
    for (const e of decoded) {
      expect(e.tripwire).toBe(KEY);
      expect(e.contract).toBe(CLAIMER);
    }
    expect(StrKey.isValidContract(KEY)).toBe(false);
  });
});

describe('decodeZkEvent refuses anything off schema', () => {
  const refuses = (ev: ReturnType<typeof tamper>, msg: RegExp) => {
    expect(() => decodeZkEvent(ev, CLAIMER)).toThrow(ZkEventError);
    expect(() => decodeZkEvent(ev, CLAIMER)).toThrow(msg);
  };

  test('an event from another contract', () => refuses(tamper(4, { contractId: TRIPWIRE }), /not the claimer/));
  test('unknown kind', () => refuses(tamper(4, { topic: [sym('claimed')] }), /unknown kind claimed/));
  test('extra topic', () => refuses(tamper(4, { topic: [sym('anon_claimed'), sym('x')] }), /one symbol topic/));
  test('non-symbol topic', () => refuses(tamper(4, { topic: [xdr.ScVal.scvU32(1)] }), /one symbol topic/));
  test('value not a map', () => refuses(tamper(4, { value: xdr.ScVal.scvU32(1) }), /value must be a map/));
  test('missing field', () => refuses(tamper(4, { value: claimedMap({ recipient: null }) }), /missing field recipient/));
  test('extra field', () => refuses(tamper(4, { value: claimedMap({ zz: xdr.ScVal.scvU32(1) }) }), /unexpected field zz/));
  test('31 byte hash', () =>
    refuses(tamper(4, { value: claimedMap({ nullifier_hash: b32('00'.repeat(31)) }) }), /must be 32 bytes/));
  test('string instead of bytes', () =>
    refuses(tamper(4, { value: claimedMap({ wasm_hash: xdr.ScVal.scvString('ab'.repeat(32)) }) }), /BytesN<32>/));
  test('u64 where the struct has u32', () => {
    const v = xdr.ScVal.scvMap([
      entry('index', nativeToScVal(1, { type: 'u64' })),
      entry('leaf', b32('00'.repeat(32))),
      entry('root', b32('00'.repeat(32))),
    ]);
    refuses(tamper(0, { value: v }), /index must be u32/);
  });
  test('announced exploit must be a contract', () => {
    const v = xdr.ScVal.scvMap([
      entry('exploit', new Address(HUNTER).toScVal()),
      entry('ledger', xdr.ScVal.scvU32(1)),
      entry('wasm_hash', b32('00'.repeat(32))),
    ]);
    refuses(tamper(3, { value: v }), /exploit is not a valid C\.\.\. address/);
  });
  test('bad txHash or id', () => {
    refuses(tamper(4, { txHash: 'XYZ' }), /invalid txHash/);
    refuses(tamper(4, { id: '1-2' }), /invalid event id/);
  });
});

describe('zkFacts from proofs/zk.json', () => {
  test('limits come from the recorded claim_anon cost', () => {
    const f = zkFacts(zkProofs, CLAIMER);
    expect(f).toEqual({
      deployLedger: 6482334,
      limits: {
        claimInstructions: 117838752,
        instructionLimit: INSTRUCTION_LIMIT,
        envelopeBytes: 10328,
        feeChargedStroops: '110745',
      },
    });
  });

  test('another claimer, a missing or malformed file: nulls, never borrowed numbers', () => {
    expect(zkFacts(zkProofs, TRIPWIRE)).toEqual({ deployLedger: null, limits: NO_LIMITS });
    expect(zkFacts(null, CLAIMER)).toEqual({ deployLedger: null, limits: NO_LIMITS });
    expect(zkFacts({ contracts: 7 }, CLAIMER)).toEqual({ deployLedger: null, limits: NO_LIMITS });
  });
});

describe('ZK config', () => {
  const base = { DATABASE_URL: 'postgresql://decoy:decoy@localhost:5433/decoy' };
  const issues = (env: Record<string, string>) => {
    try {
      loadConfig({ ...base, ...env });
    } catch (err) {
      if (err instanceof ConfigError) return err.issues.join('\n');
      throw err;
    }
    return '';
  };

  test('off by default and when compose passes empty strings', () => {
    expect(loadConfig(base).zk).toBeNull();
    expect(loadConfig({ ...base, ZK_CLAIMER_ID: '', ZK_TRIPWIRE_ID: ' ', ZK_START_LEDGER: '' }).zk).toBeNull();
  });

  test('both ids turn it on; the start ledger is optional', () => {
    expect(loadConfig({ ...base, ZK_CLAIMER_ID: CLAIMER, ZK_TRIPWIRE_ID: ZK_TRIPWIRE }).zk).toEqual(ZK);
    expect(
      loadConfig({ ...base, ZK_CLAIMER_ID: CLAIMER, ZK_TRIPWIRE_ID: ZK_TRIPWIRE, ZK_START_LEDGER: '6482334' }).zk,
    ).toEqual({ ...ZK, startLedger: 6482334 });
  });

  test('ids are checksum-checked contract strkeys', () => {
    expect(issues({ ZK_CLAIMER_ID: `${CLAIMER.slice(0, -1)}A`, ZK_TRIPWIRE_ID: ZK_TRIPWIRE })).toContain(
      'ZK_CLAIMER_ID must be a C... contract id',
    );
    expect(issues({ ZK_CLAIMER_ID: CLAIMER, ZK_TRIPWIRE_ID: HUNTER })).toContain(
      'ZK_TRIPWIRE_ID must be a C... contract id',
    );
  });

  test('one id without the other, equal ids, or a start ledger alone are refused', () => {
    expect(issues({ ZK_CLAIMER_ID: CLAIMER })).toContain('ZK_TRIPWIRE_ID: required when ZK_CLAIMER_ID is set');
    expect(issues({ ZK_TRIPWIRE_ID: ZK_TRIPWIRE })).toContain('ZK_CLAIMER_ID: required when ZK_TRIPWIRE_ID is set');
    expect(issues({ ZK_CLAIMER_ID: CLAIMER, ZK_TRIPWIRE_ID: CLAIMER })).toContain('must differ from ZK_TRIPWIRE_ID');
    expect(issues({ ZK_START_LEDGER: '5' })).toContain('ZK_START_LEDGER: set without ZK_CLAIMER_ID');
  });

  test('start ledger bounds', () => {
    const on = { ZK_CLAIMER_ID: CLAIMER, ZK_TRIPWIRE_ID: ZK_TRIPWIRE };
    expect(issues({ ...on, ZK_START_LEDGER: '0' })).toContain('ZK_START_LEDGER');
    expect(issues({ ...on, ZK_START_LEDGER: '4294967296' })).toContain('ZK_START_LEDGER');
    expect(issues({ ...on, ZK_START_LEDGER: '1.5' })).toContain('ZK_START_LEDGER');
  });
});

/** getHealth and scripted getEvents pages, like the RPC. */
class FakeRpc {
  requests: Record<string, unknown>[] = [];
  pages: { events: Raw[]; cursor: string }[] = [];
  latest = fx.latestLedger;
  oldest = fx.oldestLedger;
  server = {
    getHealth: async () => ({ status: 'healthy', latestLedger: this.latest, oldestLedger: this.oldest }),
    getEvents: async (req: Record<string, unknown>) => {
      this.requests.push(req);
      const page = this.pages.shift() ?? { events: [], cursor: cursorBefore(this.latest + 1) };
      return { ...page, latestLedger: this.latest, oldestLedger: this.oldest };
    },
  };
  get soroban() {
    return this as unknown as Soroban;
  }
}

describe('zk events indexer', () => {
  const indexer = (rpc: FakeRpc, store: FakeStore, zk: ZkConfig = ZK, deployLedger: number | null = 6482334) =>
    createZkEventsIndexer({ zk, deployLedger, soroban: rpc.soroban, store, log: silent });

  test('first run: from the deploy ledger, claimer filter only, own cursor', async () => {
    const rpc = new FakeRpc();
    const store = new FakeStore();
    rpc.pages = [{ events: fx.events, cursor: fx.cursor }];
    await indexer(rpc, store)();
    expect(rpc.requests).toEqual([
      { filters: [{ type: 'contract', contractIds: [CLAIMER] }], startLedger: 6482334, limit: 200 },
    ]);
    expect(store.appended.map((e) => e.kind)).toEqual(['committed', 'committed', 'committed', 'announced', 'anon_claimed']);
    expect([...store.cursors.keys()]).toEqual([zkCursorId(CLAIMER)]);
    expect(store.cursors.get(zkCursorId(CLAIMER))).toMatchObject({ value: fx.cursor, ledger: fx.latestLedger });
    // Nothing for the fleet: its cursor, events and alerts are untouched.
    expect(store.cursors.has(`events:${ZK_TRIPWIRE}`)).toBe(false);
    expect(await store.eventsOf(ZK_TRIPWIRE, 100)).toEqual([]);
    expect(store.alerts.size).toBe(0);
  });

  test('ZK_START_LEDGER wins over the deploy ledger; the next run resumes from the cursor', async () => {
    const rpc = new FakeRpc();
    const store = new FakeStore();
    rpc.pages = [{ events: fx.events.slice(0, 2), cursor: fx.cursor }];
    const run = indexer(rpc, store, { ...ZK, startLedger: 6474555 });
    await run();
    await run();
    expect(rpc.requests[0]).toMatchObject({ startLedger: 6474555 });
    expect(rpc.requests[1]).toMatchObject({ cursor: fx.cursor });
    expect(rpc.requests[1]).not.toHaveProperty('startLedger');
  });

  test('protocol 30 cursors (<toid>-<index>) page until the latest ledger', async () => {
    const rpc = new FakeRpc();
    const store = new FakeStore();
    // An empty page whose scan window ended early is not caught up.
    rpc.pages = [
      { events: [], cursor: cursorBefore(6_480_000) },
      { events: fx.events.slice(4), cursor: fx.cursor },
    ];
    await indexer(rpc, store)();
    expect(rpc.requests).toHaveLength(2);
    expect(rpc.requests[1]).toMatchObject({ cursor: cursorBefore(6_480_000) });
    expect(store.cursors.get(zkCursorId(CLAIMER))!.ledger).toBe(fx.latestLedger);
  });

  test('a malformed event stops the pass before its page is stored, so the cursor never skips it', async () => {
    const rpc = new FakeRpc();
    const store = new FakeStore();
    const bad = { ...fx.events[4]!, topic: [sym('mystery').toXDR('base64')] };
    rpc.pages = [{ events: [...fx.events.slice(0, 4), bad], cursor: fx.cursor }];
    await expect(indexer(rpc, store)()).rejects.toThrow(ZkEventError);
    expect(store.appended).toEqual([]);
    expect(store.cursors.size).toBe(0);
  });

  test('outside retention it starts at the oldest ledger and logs the gap', async () => {
    const rpc = new FakeRpc();
    const store = new FakeStore();
    const { log, lines } = capturingLogger();
    rpc.oldest = 6_500_000;
    rpc.latest = 6_500_010;
    await createZkEventsIndexer({ zk: ZK, deployLedger: 6482334, soroban: rpc.soroban, store, log })();
    expect(rpc.requests[0]).toMatchObject({ startLedger: 6_500_000 });
    expect(lines.some((l) => String(l.msg).includes('outside RPC retention'))).toBe(true);
  });
});

describe('withZkPass', () => {
  test('the claimer pass runs after a failed fleet pass, and the fleet error still surfaces', async () => {
    const order: string[] = [];
    const run = withZkPass(
      async () => {
        order.push('main');
        throw new Error('main down');
      },
      async () => void order.push('zk'),
      silent,
    );
    await expect(run()).rejects.toThrow('main down');
    expect(order).toEqual(['main', 'zk']);
  });

  test('a failed claimer pass is logged as ZK_EVENTS_FAILED and never thrown', async () => {
    const { log, lines } = capturingLogger();
    const run = withZkPass(async () => {}, async () => Promise.reject(new Error('zk down')), log);
    await run();
    expect(lines.find((l) => l.alert === 'ZK_EVENTS_FAILED')).toBeDefined();
  });

  test('off: the fleet indexer is used as is', () => {
    const main = async () => {};
    expect(withZkPass(main, null, silent)).toBe(main);
  });
});

describe('the fleet pipeline ignores claimer rows', () => {
  test('alert rules skip them even if decoded with the tripwire spec path', () => {
    const decoded = decodeAll();
    expect(alertsForEvents(decoded, Date.now())).toEqual([]);
  });

  test('fleet queries by tripwire never see them', async () => {
    const store = new FakeStore();
    await store.append(decodeAll(), zkCursorId(CLAIMER), fx.cursor, fx.latestLedger);
    expect(await store.eventsOf(ZK_TRIPWIRE, 100)).toEqual([]);
    expect(await store.countEvents(ZK_TRIPWIRE, ['committed', 'anon_claimed'], 0, 1e9)).toBe(0);
    expect(await store.countEvents(KEY, ['committed'], 0, 1e9)).toBe(3);
  });

  test('/v1/events for the main tripwire is byte-identical with claimer rows present', async () => {
    const tripwireSpec = new contract.Spec(spec.spec);
    const fleetRow = (e: DecodedEvent) => ({
      tripwire: e.tripwire,
      id: e.id,
      contract: e.contract,
      kind: e.kind,
      data: e.data,
      ledger: e.ledger,
      txHash: e.txHash,
      ts: e.ts.toISOString(),
    });
    // A main fleet row and the claimer rows share kind names ("committed") on purpose.
    const main = decodeEvent(raw(fx.events[0]!), TRIPWIRE, tripwireSpec);
    const deployments = new FakeDeployments({ tripwireId: TRIPWIRE, deployLedger: 1, source: 'proofs' });
    const body = async (withZk: boolean) => {
      const events = new FakeEvents();
      events.rows.push(fleetRow({ ...main, tripwire: TRIPWIRE }));
      if (withZk) events.rows.push(...decodeAll().map(fleetRow));
      const { app } = await makeApp({ events, deployments });
      const out = [
        (await app.inject({ url: '/v1/events' })).body,
        (await app.inject({ url: '/v1/events?kind=committed' })).body,
        (await app.inject({ url: '/v1/alerts' })).body,
      ];
      await app.close();
      return out;
    };
    expect(await body(true)).toEqual(await body(false));
  });
});

/** Claimer and tripwire reads answered as ScVals, the tripwire through its real spec. */
class FakeSoroban {
  calls: string[] = [];
  fail: Error | null = null;
  delayMs = 0;
  claimerTripwire = ZK_TRIPWIRE;
  status: xdr.ScVal = xdr.ScVal.scvVec([
    sym('Frozen'),
    xdr.ScVal.scvVec([sym('Claimed'), new Address(CLAIMER).toScVal()]),
    xdr.ScVal.scvU32(6482347),
  ]);
  root: xdr.ScVal = b32(zkProofs.zk.root);
  spent = new Set([SPENT]);

  async spec() {
    return new contract.Spec(spec.spec);
  }

  async simulate(id: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    this.calls.push(`${id === CLAIMER ? 'claimer' : 'tripwire'}.${method}`);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.fail) throw this.fail;
    const pools = [zkProofs.contracts.decoy, ...zkProofs.contracts.production];
    if (id === CLAIMER) {
      if (method === 'tripwire') return new Address(this.claimerTripwire).toScVal();
      if (method === 'latest_root') return this.root;
      if (method === 'next_index') return xdr.ScVal.scvU32(3);
      if (method === 'is_spent') {
        const hex = Buffer.from(scValToNative(args[0]!) as Uint8Array).toString('hex');
        return xdr.ScVal.scvBool(this.spent.has(hex));
      }
    }
    if (id === ZK_TRIPWIRE) {
      if (method === 'status') return this.status;
      if (method === 'versions') return xdr.ScVal.scvVec(pools.map(() => xdr.ScVal.scvU32(99)));
      if (method === 'fleet') return xdr.ScVal.scvVec(pools.map((p) => new Address(p).toScVal()));
    }
    throw new Error(`unexpected read ${id}.${method}`);
  }

  get soroban() {
    return this as unknown as Soroban;
  }
}

describe('ZkService', () => {
  const service = (fake: FakeSoroban, events = new FakeEvents(), zk: ZkConfig | null = ZK, readDeadlineMs = 10_000) =>
    new ZkService(zk, {
      soroban: fake.soroban,
      events,
      log: silent,
      network: 'testnet',
      limits: zkFacts(zkProofs, CLAIMER).limits,
      cacheTtlMs: 5_000,
      cacheStaleMs: 0,
      readDeadlineMs,
    });
  const indexed = () => {
    const events = new FakeEvents();
    for (const e of decodeAll()) events.rows.push({ ...e, ts: e.ts.toISOString() });
    return events;
  };

  test('off: {deployed:false} and no chain reads; nullifier lookups are 404', async () => {
    const fake = new FakeSoroban();
    const s = service(fake, new FakeEvents(), null);
    expect(await s.view()).toEqual({ deployed: false });
    const err = await s.nullifier(SPENT).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PublicError);
    expect((err as PublicError).statusCode).toBe(404);
    expect(fake.calls).toEqual([]);
  });

  test('the full view: live state, indexed events newest first, claims with spent, limits', async () => {
    const view = (await service(new FakeSoroban(), indexed()).view()) as ZkView;
    expect(view).toMatchObject({
      deployed: true,
      network: 'testnet',
      claimer: CLAIMER,
      tripwire: ZK_TRIPWIRE,
      decoy: zkProofs.contracts.decoy,
      production: zkProofs.contracts.production,
      status: { state: 'Frozen', reason: 'Claimed', by: CLAIMER, ledger: 6482347 },
      versions: [99, 99, 99],
      tree: { depth: 20, nextIndex: 3, latestRoot: zkProofs.zk.root },
      limits: { claimInstructions: 117838752, instructionLimit: 400000000, envelopeBytes: 10328, feeChargedStroops: '110745' },
    });
    expect(view.events.map((e) => e.kind)).toEqual(['anon_claimed', 'announced', 'committed', 'committed', 'committed']);
    expect(view.events[0]).not.toHaveProperty('contract');
    expect(view.claims).toEqual([
      {
        txHash: zkProofs.zk.claimTx,
        nullifierHash: SPENT,
        recipient: zkProofs.zk.recipient,
        wasmHash: zkProofs.wasm.exploit_demo,
        ledger: 6482347,
        ts: '2026-12-28T05:23:16.000Z',
        spent: true,
      },
    ]);
  });

  test('armed fleet, empty tree: nulls rather than invented values', async () => {
    const fake = new FakeSoroban();
    fake.status = xdr.ScVal.scvVec([sym('Armed')]);
    fake.root = xdr.ScVal.scvVoid();
    const view = (await service(fake).view()) as ZkView;
    expect(view.status).toEqual({ state: 'Armed', reason: null, by: null, ledger: null });
    expect(view.tree.latestRoot).toBeNull();
    expect(view.claims).toEqual([]);
  });

  test('chain reads are cached; nullifier lookups share the spent cache', async () => {
    const fake = new FakeSoroban();
    const s = service(fake, indexed());
    await s.view();
    const first = fake.calls.length;
    await s.view();
    expect(await s.nullifier(SPENT)).toEqual({ nullifierHash: SPENT, spent: true });
    expect(fake.calls.length).toBe(first);
    expect(await s.nullifier(UNSPENT)).toEqual({ nullifierHash: UNSPENT, spent: false });
    expect(fake.calls.at(-1)).toBe('claimer.is_spent');
  });

  test('a flood of distinct nullifier lookups cannot evict the cached view', async () => {
    const fake = new FakeSoroban();
    const s = service(fake, indexed());
    await s.view();
    for (let i = 0; i < 1_100; i++) await s.nullifier(i.toString(16).padStart(64, '0'));
    const before = fake.calls.length;
    await s.view();
    expect(fake.calls.slice(before)).toEqual([]);
  });

  test('a claimer that belongs to another tripwire is refused', async () => {
    const fake = new FakeSoroban();
    fake.claimerTripwire = TRIPWIRE;
    const err = (await service(fake).view().catch((e: unknown) => e)) as PublicError;
    expect(err).toBeInstanceOf(PublicError);
    expect(err.code).toBe('ZK_MISCONFIGURED');
  });

  test('RPC and contract failures become fixed public errors', async () => {
    const fake = new FakeSoroban();
    fake.fail = new Error('socket hang up at /internal/path');
    const rpcErr = (await service(fake).view().catch((e: unknown) => e)) as PublicError;
    expect(rpcErr.code).toBe('RPC_UNAVAILABLE');
    expect(rpcErr.message).not.toContain('/internal');
    fake.fail = new ContractCallError('is_spent', 309, 'ProofRejected', [], 'Error(Contract, #309)');
    const cErr = (await service(fake).nullifier(UNSPENT).catch((e: unknown) => e)) as PublicError;
    expect(cErr.code).toBe('CONTRACT_READ_FAILED');
  });

  test('slow RPC fails the request at the deadline with 504', async () => {
    const fake = new FakeSoroban();
    fake.delayMs = 200;
    const err = (await service(fake, new FakeEvents(), ZK, 20).view().catch((e: unknown) => e)) as PublicError;
    expect(err.statusCode).toBe(504);
    expect(err.code).toBe('RPC_TIMEOUT');
  });

  test('nullifier hashes are validated before any simulation', async () => {
    const fake = new FakeSoroban();
    const s = service(fake);
    for (const bad of [SPENT.toUpperCase(), SPENT.slice(2), `${SPENT}00`, `0x${SPENT.slice(2)}`, 'g'.repeat(64)]) {
      const err = (await s.nullifier(bad).catch((e: unknown) => e)) as PublicError;
      expect(err.statusCode).toBe(400);
    }
    expect(fake.calls).toEqual([]);
  });
});

describe('GET /v1/zk and /v1/zk/nullifier/:hash', () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  test('off: only {deployed:false}', async () => {
    ({ app } = await makeApp());
    const res = await app.inject({ url: '/v1/zk' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ deployed: false });
  });

  test('on: the view through the response schema, cacheable for 5 s', async () => {
    const zk = new FakeZk();
    zk.viewValue = {
      deployed: true,
      network: 'testnet',
      claimer: CLAIMER,
      tripwire: ZK_TRIPWIRE,
      decoy: null,
      production: [],
      status: { state: 'Armed', reason: null, by: null, ledger: null },
      versions: [1],
      tree: { depth: 20, nextIndex: 0, latestRoot: null },
      events: [],
      claims: [],
      limits: NO_LIMITS,
      internal: 'dropped',
    } as unknown as ZkView;
    ({ app } = await makeApp({ zk }));
    const res = await app.inject({ url: '/v1/zk' });
    expect(res.headers['cache-control']).toBe('public, max-age=5');
    const body = res.json() as Record<string, unknown>;
    expect(body).not.toHaveProperty('internal');
    expect(body.limits).toEqual({ claimInstructions: null, instructionLimit: 400000000, envelopeBytes: null, feeChargedStroops: null });
  });

  test('a spent and an unspent nullifier', async () => {
    const zk = new FakeZk();
    zk.spent.add(SPENT);
    ({ app } = await makeApp({ zk }));
    expect((await app.inject({ url: `/v1/zk/nullifier/${SPENT}` })).json()).toEqual({ nullifierHash: SPENT, spent: true });
    expect((await app.inject({ url: `/v1/zk/nullifier/${UNSPENT}` })).json()).toEqual({ nullifierHash: UNSPENT, spent: false });
  });

  test('anything but 64 lowercase hex is a 400 that never reaches the chain', async () => {
    const zk = new FakeZk();
    ({ app } = await makeApp({ zk }));
    for (const bad of [SPENT.toUpperCase(), SPENT.slice(1), `${SPENT}0`, `0x${SPENT.slice(2)}`, `${SPENT.slice(1)}'`]) {
      const res = await app.inject({ url: `/v1/zk/nullifier/${encodeURIComponent(bad)}` });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ statusCode: 400, code: 'FST_ERR_VALIDATION' });
    }
    expect(zk.nullifierCalls).toEqual([]);
  });

  test('errors keep the public shape and never leak a stack', async () => {
    const zk = new FakeZk();
    zk.failWith = new Error('boom at /srv/app/src/services/zk.ts:42');
    ({ app } = await makeApp({ zk }));
    const res = await app.inject({ url: '/v1/zk' });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ statusCode: 500, code: 'INTERNAL', message: 'Internal Server Error' });
    expect(res.body).not.toContain('zk.ts');
    zk.failWith = new PublicError(502, 'RPC_UNAVAILABLE', 'Stellar RPC request failed, try again shortly');
    const up = await app.inject({ url: `/v1/zk/nullifier/${SPENT}` });
    expect(up.statusCode).toBe(502);
    expect(up.headers['cache-control']).toBeUndefined();
  });
});

describe('nullifier lookups stay out of the logs', () => {
  // A hunter checking an unspent note would pair their IP with the hash their claim later reveals.
  test('Fastify: no access log line carries the hash, while other routes still log', async () => {
    const { log, lines } = capturingLogger();
    log.level = 'info';
    const events = new FakeEvents();
    const zk = new FakeZk();
    zk.failWith = new PublicError(502, 'RPC_UNAVAILABLE', 'Stellar RPC request failed, try again shortly');
    const app = await buildApp({
      config: testConfig,
      logger: log,
      chain: new FakeChain(),
      events,
      alerts: events,
      db: events,
      deployments: new FakeDeployments(),
      zk,
      relay: new FakeRelay(),
    });
    await app.inject({ url: `/v1/zk/nullifier/${UNSPENT}`, remoteAddress: '203.0.113.7' });
    await app.inject({ url: '/v1/zk', remoteAddress: '203.0.113.7' });
    await app.close();
    const dump = JSON.stringify(lines);
    expect(dump).not.toContain(UNSPENT);
    expect(lines.some((l) => (l.req as { url?: string } | undefined)?.url === '/v1/zk')).toBe(true);
  });

  test('Worker router: an unhandled error logs the route, not the hash', async () => {
    const { log, lines } = capturingLogger();
    const events = new FakeEvents();
    const zk = new FakeZk();
    zk.failWith = new Error('boom');
    const router = createFetchRouter({
      chain: new FakeChain(),
      events,
      alerts: events,
      db: events,
      deployments: new FakeDeployments(),
      zk,
      relay: new FakeRelay(),
      corsOrigins: [],
      rateLimitMax: 100,
      log,
    });
    const res = await router(new Request(`http://api.test/v1/zk/nullifier/${UNSPENT}`));
    expect(res.status).toBe(500);
    const dump = JSON.stringify(lines);
    expect(dump).toContain('/v1/zk/nullifier/:hash');
    expect(dump).not.toContain(UNSPENT);
  });
});

describe('ZkService.leaves', () => {
  const service = (events: FakeEvents, zk: ZkConfig | null = ZK) =>
    new ZkService(zk, {
      soroban: new FakeSoroban().soroban,
      events,
      log: silent,
      network: 'testnet',
      limits: NO_LIMITS,
      cacheTtlMs: 5_000,
      cacheStaleMs: 0,
    });
  const indexed = (filter: (e: DecodedEvent) => boolean = () => true) => {
    const events = new FakeEvents();
    for (const e of decodeAll().filter(filter)) events.rows.push({ ...e, ts: e.ts.toISOString() });
    return events;
  };

  test('the real testnet leaves in index order, with root, ledger and tx; never an RPC call', async () => {
    const fake = new FakeSoroban();
    const s = new ZkService(ZK, { soroban: fake.soroban, events: indexed(), log: silent, network: 'testnet', limits: NO_LIMITS, cacheTtlMs: 5_000, cacheStaleMs: 0 });
    const view = await s.leaves(0, 1000);
    const committed = decodeAll().filter((e) => e.kind === 'committed');
    expect(view.claimer).toBe(CLAIMER);
    expect(view.nextIndex).toBe(3);
    expect(view.leaves).toEqual(
      committed.map((e) => ({ ...(e.data as { index: number; leaf: string; root: string }), ledger: e.ledger, txHash: e.txHash })),
    );
    expect(view.leaves[1]!.txHash).toBe(zkProofs.zk.hunterCommitTx);
    expect(view.leaves[2]!.root).toBe(zkProofs.zk.root);
    expect(fake.calls).toEqual([]);
  });

  test('pages by index: from and limit, nextIndex follows the last leaf', async () => {
    const s = service(indexed());
    expect((await s.leaves(1, 1)).leaves.map((l) => l.index)).toEqual([1]);
    expect((await s.leaves(1, 1)).nextIndex).toBe(2);
    expect(await s.leaves(3, 10)).toEqual({ claimer: CLAIMER, leaves: [], nextIndex: 3 });
  });

  test('a gap in the indexed leaves is a 503, never a list with a hole', async () => {
    const { log, lines } = capturingLogger();
    const events = indexed((e) => !(e.kind === 'committed' && e.data.index === 0));
    const s = new ZkService(ZK, { soroban: new FakeSoroban().soroban, events, log, network: 'testnet', limits: NO_LIMITS, cacheTtlMs: 1, cacheStaleMs: 0 });
    const err = (await s.leaves(0, 1000).catch((e: unknown) => e)) as PublicError;
    expect(err).toBeInstanceOf(PublicError);
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe('ZK_LEAVES_INCOMPLETE');
    expect(lines.some((l) => l.alert === 'ZK_LEAVES_GAP')).toBe(true);
  });

  test('a malformed stored row is an internal error, not served', async () => {
    const events = indexed();
    const row = events.rows.find((r) => r.kind === 'committed')!;
    row.data = { index: 0, leaf: 'zz', root: zkProofs.zk.root };
    const err = await service(events).leaves(0, 10).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(PublicError);
  });

  test('off: 404 NOT_DEPLOYED; bad bounds are 400 for callers that skip the schema', async () => {
    const off = (await service(indexed(), null).leaves(0, 10).catch((e: unknown) => e)) as PublicError;
    expect(off.statusCode).toBe(404);
    for (const [from, limit] of [[-1, 10], [0, 0], [0, 1001], [1.5, 10]] as const) {
      const err = (await service(indexed()).leaves(from, limit).catch((e: unknown) => e)) as PublicError;
      expect(err.statusCode).toBe(400);
    }
  });

  test('other claimers and fleet rows never leak into the list', async () => {
    const events = indexed();
    const other = decodeAll()[0]!;
    events.rows.push({ ...other, tripwire: zkEventsKey(TRIPWIRE), id: '0000000000000000001-0000000000', ts: other.ts.toISOString() });
    events.rows.push({ ...other, tripwire: ZK_TRIPWIRE, id: '0000000000000000002-0000000000', ts: other.ts.toISOString() });
    expect((await service(events).leaves(0, 10)).leaves).toHaveLength(3);
  });
});

describe('GET /v1/zk/leaves', () => {
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    app = null;
  });
  const LEAVES = {
    claimer: CLAIMER,
    leaves: [0, 1, 2].map((index) => ({ index, leaf: 'aa'.repeat(32), root: 'bb'.repeat(32), ledger: 10 + index, txHash: 'cc'.repeat(32), extra: 'dropped' })),
    nextIndex: 3,
  } as unknown as ZkLeavesView;

  test('defaults to from=0, limit=1000; schema drops unknown fields; cacheable for 5 s', async () => {
    const zk = new FakeZk();
    zk.leavesValue = LEAVES;
    ({ app } = await makeApp({ zk }));
    const res = await app.inject({ url: '/v1/zk/leaves' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=5');
    const body = res.json() as ZkLeavesView;
    expect(body.nextIndex).toBe(3);
    expect(body.leaves[0]).toEqual({ index: 0, leaf: 'aa'.repeat(32), root: 'bb'.repeat(32), ledger: 10, txHash: 'cc'.repeat(32) });
    expect(zk.leavesCalls).toEqual([[0, 1000]]);
    expect((await app.inject({ url: '/v1/zk/leaves?from=2&limit=5' })).json()).toMatchObject({ nextIndex: 3, leaves: [{ index: 2 }] });
  });

  test('bad paging is a 400 that never reaches the store', async () => {
    const zk = new FakeZk();
    zk.leavesValue = LEAVES;
    ({ app } = await makeApp({ zk }));
    for (const q of ['from=-1', 'limit=0', 'limit=1001', 'from=abc', 'from=1048577', 'x=1']) {
      const res = await app.inject({ url: `/v1/zk/leaves?${q}` });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ statusCode: 400, code: 'FST_ERR_VALIDATION' });
    }
    expect(zk.leavesCalls).toEqual([]);
  });

  test('off is 404 NOT_DEPLOYED; failures keep the public shape and no cache header', async () => {
    const zk = new FakeZk();
    ({ app } = await makeApp({ zk }));
    const off = await app.inject({ url: '/v1/zk/leaves' });
    expect(off.statusCode).toBe(404);
    expect(off.json()).toMatchObject({ code: 'NOT_DEPLOYED' });
    zk.failWith = new PublicError(503, 'ZK_LEAVES_INCOMPLETE', 'Leaf 0 is not indexed; the leaf list cannot be served');
    const gap = await app.inject({ url: '/v1/zk/leaves' });
    expect(gap.statusCode).toBe(503);
    expect(gap.headers['cache-control']).toBeUndefined();
  });
});
