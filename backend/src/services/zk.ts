import { Address, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { ZkConfig } from '../config.ts';
import { TtlCache } from '../lib/cache.ts';
import { PublicError, upstreamFailed } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import { CLAIMER_ERRORS, ContractCallError } from '../lib/stellar/errors.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { Tripwire } from '../lib/stellar/tripwire.ts';
import { HEX32, zkEventsKey } from '../lib/stellar/zk-events.ts';
import type { ZkLimits } from '../lib/zk-proofs.ts';
import type { EventStore, StoredEvent } from './events-store.ts';

/** Merkle depth, fixed in the claimer (`DEPTH`) and the circuit; no view exposes it. */
export const ZK_TREE_DEPTH = 20;
/** Newest claimer events returned by /v1/zk; claims are read separately so commits cannot crowd them out. */
export const ZK_EVENTS_LIMIT = 200;
export const ZK_CLAIMS_LIMIT = 100;

export interface ZkNotDeployed {
  deployed: false;
}

export interface ZkStatus {
  state: 'Armed' | 'Frozen';
  /** On-chain `Reason` variant. */
  reason: 'Claimed' | 'Breach' | null;
  by: string | null;
  ledger: number | null;
}

export interface ZkEventView {
  id: string;
  kind: string;
  data: unknown;
  ledger: number;
  txHash: string;
  ts: string;
}

export interface ZkClaim {
  txHash: string;
  nullifierHash: string;
  recipient: string;
  wasmHash: string;
  ledger: number;
  ts: string;
  spent: boolean;
}

export interface ZkView {
  deployed: true;
  network: string;
  claimer: string;
  tripwire: string;
  decoy: string | null;
  production: string[];
  status: ZkStatus;
  versions: number[];
  tree: { depth: number; nextIndex: number; latestRoot: string | null };
  events: ZkEventView[];
  claims: ZkClaim[];
  limits: ZkLimits;
}

export interface ZkLeaf {
  index: number;
  leaf: string;
  root: string;
  ledger: number;
  txHash: string;
}

export interface ZkLeavesView {
  claimer: string;
  leaves: ZkLeaf[];
  /** Index to ask for next; equals the indexed leaf count on the last page. */
  nextIndex: number;
}

/** Leaves per /v1/zk/leaves page; the tree holds 2^20. */
export const ZK_LEAVES_MAX = 1000;

export interface NullifierView {
  nullifierHash: string;
  spent: boolean;
}

/** What the HTTP layer needs for anonymous claims. Tests inject a fake. */
export interface ZkReader {
  view(): Promise<ZkView | ZkNotDeployed>;
  /** `hash` is already validated as 64 lowercase hex. */
  nullifier(hash: string): Promise<NullifierView>;
  /** Committed leaves in index order from `from`; both already validated. */
  leaves(from: number, limit: number): Promise<ZkLeavesView>;
}

interface ChainPart {
  decoy: string | null;
  production: string[];
  status: ZkStatus;
  versions: number[];
  tree: ZkView['tree'];
}

export const zkNotConfigured = () =>
  new PublicError(404, 'NOT_DEPLOYED', 'ZK claims are not configured: set ZK_CLAIMER_ID and ZK_TRIPWIRE_ID');

const bytes32 = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex'));

/** Claimer and tripwire views read by simulation, plus the claimer events the indexer stored. */
export class ZkService implements ZkReader {
  private readonly cache: TtlCache;
  // Lookup keys are client-chosen, so they get their own map and cannot evict the view's entries.
  private readonly lookups: TtlCache;
  private scopeChecked = false;

  constructor(
    private readonly zk: ZkConfig | null,
    private readonly deps: {
      soroban: Soroban;
      events: EventStore;
      log: Logger;
      network: string;
      limits: ZkLimits;
      cacheTtlMs: number;
      cacheStaleMs: number;
      readDeadlineMs?: number;
    },
  ) {
    this.cache = new TtlCache(deps.cacheTtlMs, Date.now, 1_000, deps.cacheStaleMs);
    this.lookups = new TtlCache(deps.cacheTtlMs, Date.now, 1_000, deps.cacheStaleMs);
  }

  private async deadline<T>(load: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PublicError(504, 'RPC_TIMEOUT', 'Stellar RPC is slow, try again shortly')),
        this.deps.readDeadlineMs ?? 10_000,
      );
    });
    try {
      return await Promise.race([load, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async guard<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PublicError) throw err;
      this.deps.log.error({ err, what }, 'zk chain read failed');
      if (err instanceof ContractCallError) {
        throw new PublicError(502, 'CONTRACT_READ_FAILED', `ZK read failed: ${err.message}`);
      }
      throw upstreamFailed();
    }
  }

  private claimerRead(method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    return this.deps.soroban.simulate((this.zk as ZkConfig).claimerId, method, args, CLAIMER_ERRORS);
  }

  /** The claimer must hunt on ZK_TRIPWIRE_ID, or every number here would describe the wrong fleet. */
  private async checkScope(zk: ZkConfig): Promise<void> {
    if (this.scopeChecked) return;
    const tw = String(scValToNative(await this.claimerRead('tripwire')));
    if (tw !== zk.tripwireId) {
      this.deps.log.error({ claimer: zk.claimerId, claimerTripwire: tw, configured: zk.tripwireId }, 'zk: claimer scope mismatch');
      throw new PublicError(502, 'ZK_MISCONFIGURED', 'ZK claimer does not belong to the configured tripwire');
    }
    this.scopeChecked = true;
  }

  private chainPart(zk: ZkConfig): Promise<ChainPart> {
    return this.cache.get(`zk:${zk.claimerId}`, () =>
      this.guard('zk view', async () => {
        const tw = new Tripwire(this.deps.soroban, zk.tripwireId);
        const [, status, versions, pools, root, next] = await Promise.all([
          this.checkScope(zk),
          tw.status(),
          tw.versions(),
          tw.fleet(),
          this.claimerRead('latest_root'),
          this.claimerRead('next_index'),
        ]);
        return {
          decoy: pools[0] ?? null,
          production: pools.slice(1),
          status:
            status.state === 'armed'
              ? { state: 'Armed', reason: null, by: null, ledger: null }
              : {
                  state: 'Frozen',
                  reason: status.reason === 'claimed' ? 'Claimed' : 'Breach',
                  by: status.by,
                  ledger: status.ledger,
                },
          versions,
          tree: { depth: ZK_TREE_DEPTH, nextIndex: decodeU32(next), latestRoot: decodeRoot(root) },
        };
      }),
    );
  }

  private spent(zk: ZkConfig, hash: string, cache: TtlCache = this.cache): Promise<boolean> {
    return cache.get(this.spentKey(zk, hash), () =>
      this.guard('is_spent', async () => {
        const v = await this.claimerRead('is_spent', [bytes32(hash)]);
        if (v.type !== 'scvBool') throw new Error(`is_spent returned ${v.type}`);
        return Boolean(scValToNative(v));
      }),
    );
  }

  private spentKey(zk: ZkConfig, hash: string): string {
    return `zk-spent:${zk.claimerId}:${hash}`;
  }

  async view(): Promise<ZkView | ZkNotDeployed> {
    const zk = this.zk;
    if (!zk) return { deployed: false };
    const key = zkEventsKey(zk.claimerId);
    // Events come from Postgres, like /v1/events; a database failure is a generic 500.
    const [chain, events, claimRows] = await Promise.all([
      this.deadline(this.chainPart(zk)),
      this.deps.events.list({ tripwire: key, limit: ZK_EVENTS_LIMIT }),
      this.deps.events.list({ tripwire: key, kind: 'anon_claimed', limit: ZK_CLAIMS_LIMIT }),
    ]);
    const claims = claimRows.map(claimOf);
    const spent = await this.deadline(mapLimit(claims, 4, (c) => this.spent(zk, c.nullifierHash)));
    return {
      deployed: true,
      network: this.deps.network,
      claimer: zk.claimerId,
      tripwire: zk.tripwireId,
      ...chain,
      events: events.map(({ contract: _c, ...e }) => e),
      claims: claims.map((c, i) => ({ ...c, spent: spent[i] as boolean })),
      limits: this.deps.limits,
    };
  }

  async nullifier(hash: string): Promise<NullifierView> {
    const zk = this.zk;
    if (!zk) throw zkNotConfigured();
    if (!HEX32.test(hash)) throw new PublicError(400, 'BAD_REQUEST', 'nullifier hash must be 64 lowercase hex characters');
    // A claim's flag is already cached by the view; anything else goes through the lookup cache.
    const known = this.cache.peek<boolean>(this.spentKey(zk, hash));
    const spent = known ?? (await this.deadline(this.spent(zk, hash, this.lookups)));
    return { nullifierHash: hash, spent };
  }

  /**
   * Indexed `committed` rows in chain order, which is index order. A row whose index is
   * not its position means the indexer missed leaves (it started after the first commit),
   * so the page is refused rather than served with a hole a prover would trip on.
   */
  async leaves(from: number, limit: number): Promise<ZkLeavesView> {
    const zk = this.zk;
    if (!zk) throw zkNotConfigured();
    if (!Number.isInteger(from) || from < 0 || !Number.isInteger(limit) || limit < 1 || limit > ZK_LEAVES_MAX) {
      throw new PublicError(400, 'BAD_REQUEST', `from must be a non-negative integer and limit 1 to ${ZK_LEAVES_MAX}`);
    }
    const rows = await this.deps.events.chainOrder({ tripwire: zkEventsKey(zk.claimerId), kind: 'committed', offset: from, limit });
    const leaves = rows.map((r, i) => {
      const l = leafOf(r);
      if (l.index !== from + i) {
        this.deps.log.error({ claimer: zk.claimerId, expected: from + i, got: l.index, alert: 'ZK_LEAVES_GAP' }, 'zk leaves: indexed leaves have a gap');
        throw new PublicError(503, 'ZK_LEAVES_INCOMPLETE', `Leaf ${from + i} is not indexed; the leaf list cannot be served`);
      }
      return l;
    });
    return { claimer: zk.claimerId, leaves, nextIndex: from + leaves.length };
  }
}

function leafOf(e: StoredEvent): ZkLeaf {
  const d = e.data as Record<string, unknown>;
  const { index, leaf, root } = d ?? {};
  if (!Number.isInteger(index) || typeof leaf !== 'string' || !HEX32.test(leaf) || typeof root !== 'string' || !HEX32.test(root)) {
    throw new Error(`stored committed ${e.id} is malformed`);
  }
  return { index: index as number, leaf, root, ledger: e.ledger, txHash: e.txHash };
}

function decodeU32(v: xdr.ScVal): number {
  if (v.type !== 'scvU32') throw new Error(`expected u32, got ${v.type}`);
  return scValToNative(v) as number;
}

function decodeRoot(v: xdr.ScVal): string | null {
  if (v.type === 'scvVoid') return null;
  if (v.type !== 'scvBytes') throw new Error(`expected Option<BytesN<32>>, got ${v.type}`);
  const hex = Buffer.from(scValToNative(v) as Uint8Array).toString('hex');
  if (!HEX32.test(hex)) throw new Error('latest_root is not 32 bytes');
  return hex;
}

/** Stored rows were validated on ingest; this re-checks the fields a client will rely on. */
function claimOf(e: StoredEvent): Omit<ZkClaim, 'spent'> {
  const d = e.data as Record<string, unknown>;
  const s = (k: string) => {
    const v = d?.[k];
    if (typeof v !== 'string') throw new Error(`stored anon_claimed ${e.id} lacks ${k}`);
    return v;
  };
  const nullifierHash = s('nullifier_hash');
  if (!HEX32.test(nullifierHash)) throw new Error(`stored anon_claimed ${e.id} has a bad nullifier_hash`);
  return {
    txHash: e.txHash,
    nullifierHash,
    recipient: new Address(s('recipient')).toString(),
    wasmHash: s('wasm_hash'),
    ledger: e.ledger,
    ts: e.ts,
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
