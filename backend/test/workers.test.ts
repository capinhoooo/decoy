import { describe, expect, test } from 'bun:test';
import { Address, contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import live from './fixtures/live-events.json';
import gov from './fixtures/governance-entries.json';
import spec from './fixtures/tripwire-spec.json';
import type { Deployment, DeploymentSource } from '../src/lib/deployment.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { KeeperKey } from '../src/lib/stellar/keeper-key.ts';
import type { Soroban, TxSigner } from '../src/lib/stellar/soroban.ts';
import { AlertSink } from '../src/alerts/sink.ts';
import { createEventsIndexer, cursorBefore, cursorLedger } from '../src/workers/events.ts';
import { Job } from '../src/workers/job.ts';
import { createKeepalive } from '../src/workers/keepalive.ts';
import { createKeeper } from '../src/workers/keeper.ts';
import { FakeDeployments, FakeStore, capturingLogger, contractId } from './helpers.ts';

const TRIPWIRE = live.tripwire;
const SPEC = new contract.Spec(spec.spec);
const silent = createLogger('silent');
const cursorAt = (ledger: number) => cursorBefore(ledger + 1);

type RawEvent = (typeof live.events)[number];

export const quietSink = () => new AlertSink(silent, null);

type Page = { events: RawEvent[]; cursor: string };

/** Chain fake: scripted getEvents pages, tripwire reads answered through the real spec. */
class FakeChain {
  requests: Record<string, unknown>[] = [];
  pages: Page[] = [];
  fleet: string[] = [];
  latest = 6_400_000;
  oldest = 6_280_000;
  reads: Record<string, (args: xdr.ScVal[]) => xdr.ScVal> = {};
  submits: { method: string; args: unknown[] }[] = [];
  failSubmit: Error | null = null;

  server = {
    getHealth: async () => ({ status: 'healthy', latestLedger: this.latest, oldestLedger: this.oldest, ledgerRetentionWindow: 120_960 }),
    getEvents: async (req: Record<string, unknown>) => {
      this.requests.push(req);
      const page = this.pages.shift() ?? { events: [], cursor: cursorAt(this.latest) };
      return { ...page, latestLedger: this.latest, oldestLedger: this.oldest };
    },
  };

  async spec() {
    return SPEC;
  }

  tagHash: string | null = 'aa'.repeat(32);

  async simulateAt(id: string, method: string, args: xdr.ScVal[] = []) {
    return { retval: await this.simulate(id, method, args), latestLedger: this.latest };
  }

  async simulate(_id: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    if (method === 'tag_hash') {
      return this.tagHash ? xdr.ScVal.scvBytes(Buffer.from(this.tagHash, 'hex')) : xdr.ScVal.scvVoid();
    }
    if (method === 'fleet') return xdr.ScVal.scvVec(this.fleet.map((p) => new Address(p).toScVal()));
    const read = this.reads[method];
    if (!read) throw new Error(`unexpected read ${method}`);
    return read(args);
  }

  async submit(_signer: TxSigner, _id: string, method: string, args: xdr.ScVal[]) {
    if (this.failSubmit) throw this.failSubmit;
    this.submits.push({ method, args: args.map((a) => scValToNative(a)) });
    return { hash: 'ab'.repeat(32), ledger: this.latest, feeStroops: '100', feeBumped: false };
  }

  entryResults: { key: string; val: xdr.LedgerEntryData; liveUntilLedgerSeq?: number }[] = [];
  extends: { keys: string[]; extendTo: number }[] = [];

  async entries(keys: xdr.LedgerKey[] = []) {
    const want = new Set(keys.map((k) => k.toXDR('base64')));
    return { entries: this.entryResults.filter((e) => want.has(e.key)), latestLedger: this.latest };
  }

  async extendTtl(_signer: TxSigner, keys: xdr.LedgerKey[], extendTo: number) {
    this.extends.push({ keys: keys.map((k) => k.toXDR('base64')), extendTo });
    return { hash: 'cd'.repeat(32), ledger: this.latest, feeStroops: '100', feeBumped: false };
  }

  get soroban() {
    return this as unknown as Soroban;
  }
}

const deployed = (
  tripwireId = TRIPWIRE,
  deployLedger: number | null = 6_389_372,
  file: Record<string, unknown> | null = null,
) => new FakeDeployments({ tripwireId, deployLedger, source: 'proofs' }, file);

const synth = (n: number, ledger: number): RawEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    ...live.events[1]!,
    id: `${((BigInt(ledger) << 32n) + BigInt(i + 1) * 4096n).toString().padStart(19, '0')}-0000000000`,
    ledger,
  }));

describe('events indexer', () => {
  test('first run starts at the deploy ledger and stops once caught up', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    chain.pages = [{ events: live.events.slice(1, 4), cursor: cursorAt(chain.latest) }];
    await createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent })();
    expect(chain.requests).toHaveLength(1);
    expect(chain.requests[0]).toMatchObject({ startLedger: 6_389_372, limit: 200 });
    expect(store.appended.map((e) => e.kind)).toEqual(['committed', 'committed', 'committed']);
    expect(store.cursors.get(`events:${TRIPWIRE}`)!.ledger).toBe(chain.latest);
  });

  test('an empty page that ended its scan window is not "caught up"', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    chain.pages = [
      { events: [], cursor: cursorAt(6_390_000) },
      { events: [], cursor: cursorAt(6_399_999) },
      { events: [], cursor: cursorAt(chain.latest) },
    ];
    await createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent })();
    expect(chain.requests).toHaveLength(3);
    expect(chain.requests[1]).toMatchObject({ cursor: cursorAt(6_390_000) });
    expect(chain.requests[1]).not.toHaveProperty('startLedger');
  });

  test('a full page keeps paging even when the cursor is at the tip', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    chain.pages = [
      { events: synth(200, 6_390_100), cursor: cursorAt(chain.latest) },
      { events: [], cursor: cursorAt(chain.latest) },
    ];
    await createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent })();
    expect(chain.requests).toHaveLength(2);
    expect(store.appended).toHaveLength(200);
  });

  test('resumes from its stored cursor', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    await store.setCursor(`events:${TRIPWIRE}`, cursorAt(6_395_000), 6_395_000);
    await createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent })();
    expect(chain.requests[0]).toEqual({
      filters: [{ type: 'contract', contractIds: [TRIPWIRE] }],
      cursor: cursorAt(6_395_000),
      limit: 200,
    });
  });

  test('a fleet change rewinds to that ledger, then the rescan passes without looping', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    const deployedEv = live.events[0]!;
    const pools = SPEC.parseEvent(
      deployedEv.topic.map((t) => xdr.ScVal.fromXDR(t, 'base64')),
      xdr.ScVal.fromXDR(deployedEv.value, 'base64'),
    )!.data.pools as string[];
    const run = createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent });

    // Tick 1: the fleet was read before deploy_fleet, so the new pools are not in the filters.
    chain.pages = [{ events: live.events.slice(0, 3), cursor: cursorAt(chain.latest) }];
    await run();
    expect(chain.requests).toHaveLength(1);
    const after1 = store.cursors.get(`events:${TRIPWIRE}`)!;
    expect(after1.value).toBe(cursorBefore(deployedEv.ledger));
    expect(cursorLedger(after1.value)).toBe(deployedEv.ledger - 1);

    // Tick 2: the fleet is refetched, the filters cover the pools, and the same events pass.
    chain.fleet = pools;
    chain.pages = [{ events: live.events.slice(0, 3), cursor: cursorAt(chain.latest) }];
    await run();
    expect(chain.requests).toHaveLength(2);
    expect(chain.requests[1]).toMatchObject({ cursor: cursorBefore(deployedEv.ledger) });
    const ids = (chain.requests[1]!.filters as { contractIds: string[] }[]).flatMap((f) => f.contractIds);
    expect(ids).toEqual([TRIPWIRE, ...pools]);
    expect(store.cursors.get(`events:${TRIPWIRE}`)!.ledger).toBe(chain.latest);
  });

  test('a member later rotated out of the fleet does not make the indexer rewind forever', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    const deployedEv = live.events[0]!;
    const pools = SPEC.parseEvent(
      deployedEv.topic.map((t) => xdr.ScVal.fromXDR(t, 'base64')),
      xdr.ScVal.fromXDR(deployedEv.value, 'base64'),
    )!.data.pools as string[];
    // rotate_decoy replaced the original decoy, so today's fleet() no longer lists it.
    chain.fleet = [contractId(77), ...pools.slice(1)];
    const run = createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent });
    for (let tick = 0; tick < 3; tick++) {
      chain.pages = [{ events: live.events.slice(0, 3), cursor: cursorAt(chain.latest) }];
      await run();
    }
    expect(store.cursors.get(`events:${TRIPWIRE}`)!.ledger).toBe(chain.latest);
    const ids = (chain.requests.at(-1)!.filters as { contractIds: string[] }[]).flatMap((f) => f.contractIds);
    expect(ids).toContain(pools[0]!);
  });

  test('a rotated-out member does not stall a fresh process each tick (Workers isolates)', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    const deployedEv = live.events[0]!;
    const pools = SPEC.parseEvent(
      deployedEv.topic.map((t) => xdr.ScVal.fromXDR(t, 'base64')),
      xdr.ScVal.fromXDR(deployedEv.value, 'base64'),
    )!.data.pools as string[];
    chain.fleet = [contractId(77), ...pools.slice(1)];
    for (let tick = 0; tick < 3; tick++) {
      chain.pages = [{ events: live.events.slice(0, 3), cursor: cursorAt(chain.latest) }];
      await createEventsIndexer({ deployments: deployed(), soroban: chain.soroban, store, sink: quietSink(), log: silent })();
    }
    expect(store.cursors.get(`events:${TRIPWIRE}`)!.ledger).toBe(chain.latest);
  });

  test('a redeploy switches cursor and start ledger to the new tripwire', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    const deployments = deployed();
    const run = createEventsIndexer({ deployments, soroban: chain.soroban, store, sink: quietSink(), log: silent });
    await run();
    const next = contractId(42);
    deployments.deployment = { tripwireId: next, deployLedger: 6_399_000, source: 'proofs' } satisfies Deployment;
    await run();
    expect(chain.requests[1]).toMatchObject({ startLedger: 6_399_000 });
    expect((chain.requests[1]!.filters as { contractIds: string[] }[])[0]!.contractIds).toEqual([next]);
    const keys = [...store.cursors.keys()];
    expect(keys.filter((k) => k.startsWith('events:')).sort()).toEqual([`events:${next}`, `events:${TRIPWIRE}`].sort());
    // The tag-hash baseline is per tripwire too, so a redeploy never compares across fleets.
    expect(keys.filter((k) => k.startsWith('taghash:')).sort()).toEqual([`taghash:${next}`, `taghash:${TRIPWIRE}`].sort());
  });
});

const u256 = (v: bigint) => nativeToScVal(v, { type: 'u256' });
const health = (num: bigint, den: bigint) => xdr.ScVal.scvVec([u256(num), u256(den)]);
const armed = () => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Armed')]);
const addrOf = (args: xdr.ScVal[]) => scValToNative(args[0]!) as string;

function keeperKey(): { key: KeeperKey; calls: () => number } {
  let n = 0;
  const signer = { keypair: null, ensureFunds: async () => {} } as unknown as TxSigner;
  return {
    key: { get: async () => (n++, signer) } as unknown as KeeperKey,
    calls: () => n,
  };
}

describe('keeper worker', () => {
  const [A, B, C] = [contractId(11), contractId(12), contractId(13)];

  function fleetChain(breached: string[], healthOf: Record<string, [bigint, bigint]>) {
    const chain = new FakeChain();
    chain.fleet = [A, B, C];
    chain.reads = {
      status: armed,
      is_breached: (args) => xdr.ScVal.scvBool(breached.includes(addrOf(args))),
      checkpoint: () => health(100n, 100n),
      decoy_health: () => health(100n, 100n),
    };
    const simulate = chain.simulate.bind(chain);
    chain.simulate = async (id, method, args = []) =>
      method === 'decoy_health' && healthOf[id] ? health(...healthOf[id]!) : simulate(id, method, args);
    return chain;
  }

  test('a breached pool is tripped once and nothing is poked', async () => {
    const chain = fleetChain([B, C], { [A]: [200n, 100n] });
    const { key } = keeperKey();
    await createKeeper({ deployments: deployed(), soroban: chain.soroban, key, log: silent })();
    expect(chain.submits).toEqual([{ method: 'trip_breach', args: [B] }]);
  });

  test('only pools whose value per share rose are poked', async () => {
    const chain = fleetChain([], { [C]: [101n, 100n] });
    const { key } = keeperKey();
    await createKeeper({ deployments: deployed(), soroban: chain.soroban, key, log: silent })();
    expect(chain.submits).toEqual([{ method: 'poke', args: [C] }]);
  });

  test('a frozen fleet sends nothing and never touches the key', async () => {
    const chain = fleetChain([B], {});
    chain.reads.status = () =>
      xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Frozen'),
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Breach'), new Address(B).toScVal()]),
        nativeToScVal(5, { type: 'u32' }),
      ]);
    const { key, calls } = keeperKey();
    await createKeeper({ deployments: deployed(), soroban: chain.soroban, key, log: silent })();
    expect(chain.submits).toEqual([]);
    expect(calls()).toBe(0);
  });
});

describe('keepalive worker', () => {
  // config() is not faked, so these also cover the "TTL read failed, decide on schedule" path.
  test('bumps when never bumped and records it', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    const { key } = keeperKey();
    await createKeepalive({ deployments: deployed(), soroban: chain.soroban, key, store, intervalSec: 21_600, sink: quietSink(), log: silent })();
    expect(chain.submits.map((s) => s.method)).toEqual(['bump']);
    expect(store.cursors.get(`keepalive:${TRIPWIRE}`)?.value).toBe('ab'.repeat(32));
  });

  test('does not pay for a bump inside the interval', async () => {
    const chain = new FakeChain();
    const store = new FakeStore();
    await store.setCursor(`keepalive:${TRIPWIRE}`, 'x', 1);
    const { key, calls } = keeperKey();
    await createKeepalive({ deployments: deployed(), soroban: chain.soroban, key, store, intervalSec: 21_600, sink: quietSink(), log: silent })();
    expect(chain.submits).toEqual([]);
    expect(calls()).toBe(0);
  });

  test('a failed bump logs a KEEPALIVE_FAILED alert, counts failures and records nothing', async () => {
    const chain = new FakeChain();
    chain.failSubmit = new Error('rpc down');
    const store = new FakeStore();
    const { log, lines } = capturingLogger();
    const { key } = keeperKey();
    const run = createKeepalive({ deployments: deployed(), soroban: chain.soroban, key, store, intervalSec: 21_600, sink: quietSink(), log });
    await run();
    await run();
    const alerts = lines.filter((l) => l.alert === 'KEEPALIVE_FAILED');
    expect(alerts.map((l) => l.consecutiveFailures)).toEqual([1, 2]);
    expect(alerts.every((l) => l.level === 50)).toBe(true);
    expect(store.cursors.has(`keepalive:${TRIPWIRE}`)).toBe(false);
  });
});

describe('keepalive worker: owner dependencies', () => {
  const withOwner = () => deployed(TRIPWIRE, 6_389_372, { governance: { mlDsa: { verifier: gov.contractId } } });

  test('extends the owner dependencies to 30 days when one has under 7 days left', async () => {
    const chain = new FakeChain();
    chain.entryResults = gov.entries.map((e, i) => ({
      key: e.key,
      val: xdr.LedgerEntryData.fromXDR(e.xdr, 'base64'),
      liveUntilLedgerSeq: chain.latest + (i === 0 ? 200_000 : 17_280),
    }));
    const { key } = keeperKey();
    await createKeepalive({ deployments: withOwner(), soroban: chain.soroban, key, store: new FakeStore(), intervalSec: 21_600, sink: quietSink(), log: silent })();
    expect(chain.extends).toEqual([{ keys: gov.entries.map((e) => e.key), extendTo: 30 * 17_280 }]);
  });

  test('leaves them alone with more than 7 days left', async () => {
    const chain = new FakeChain();
    chain.entryResults = gov.entries.map((e) => ({
      key: e.key,
      val: xdr.LedgerEntryData.fromXDR(e.xdr, 'base64'),
      liveUntilLedgerSeq: chain.latest + 200_000,
    }));
    const { key } = keeperKey();
    await createKeepalive({ deployments: withOwner(), soroban: chain.soroban, key, store: new FakeStore(), intervalSec: 21_600, sink: quietSink(), log: silent })();
    expect(chain.extends).toEqual([]);
  });

  test('an archived dependency raises GOVERNANCE_ARCHIVED and pays for nothing', async () => {
    const chain = new FakeChain();
    const { log, lines } = capturingLogger();
    const { key } = keeperKey();
    await createKeepalive({ deployments: withOwner(), soroban: chain.soroban, key, store: new FakeStore(), intervalSec: 21_600, sink: quietSink(), log })();
    expect(lines.filter((l) => l.alert === 'GOVERNANCE_ARCHIVED').map((l) => l.missing)).toEqual([[`instance ${gov.contractId}`]]);
    expect(chain.extends).toEqual([]);
  });
});

describe('Job', () => {
  test('skips a tick while the previous run is active', async () => {
    let runs = 0;
    let release!: () => void;
    const job = new Job('t', 60_000, () => (runs++, new Promise<void>((r) => (release = r))), silent);
    const first = job.tick();
    await job.tick();
    expect(runs).toBe(1);
    release();
    await first;
    const third = job.tick();
    expect(runs).toBe(2);
    release();
    await third;
  });

  test('a failing run is logged and the next tick still runs', async () => {
    let runs = 0;
    const { log, lines } = capturingLogger();
    const job = new Job('t', 60_000, async () => {
      runs++;
      throw new Error('boom');
    }, log);
    await job.tick();
    await job.tick();
    expect(runs).toBe(2);
    expect(lines.filter((l) => l.msg === 'job failed')).toHaveLength(2);
  });

  test('stop waits for the in-flight run', async () => {
    let done = false;
    const job = new Job('t', 60_000, async () => {
      await new Promise((r) => setTimeout(r, 30));
      done = true;
    }, silent);
    job.start();
    await job.stop();
    expect(done).toBe(true);
  });
});

describe('deployment source fake', () => {
  test('is a DeploymentSource', () => {
    const d: DeploymentSource = deployed();
    expect(d.current()?.tripwireId).toBe(TRIPWIRE);
  });
});
