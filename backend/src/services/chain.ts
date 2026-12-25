import { TtlCache } from '../lib/cache.ts';
import type { DeploymentSource } from '../lib/deployment.ts';
import { PublicError, notDeployed, upstreamFailed } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import { ContractCallError } from '../lib/stellar/errors.ts';
import type { Executable, Soroban } from '../lib/stellar/soroban.ts';
import {
  Tripwire,
  poolHealth,
  poolPaused,
  poolState,
  type FleetStatus,
  type PendingPatch,
  type Health,
  type Snap,
  type TripwireConfig,
} from '../lib/stellar/tripwire.ts';
import { ttlReport, type TtlReport } from '../lib/stellar/ttl.ts';
import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { contractMeta, type ContractMeta } from '../lib/stellar/wasm-meta.ts';
import {
  sourceGovernance,
  sourceHashes,
  sourceRelease,
  verifyChecks,
  type VerifyView,
} from './verify.ts';

export interface NotDeployedView {
  deployed: false;
  status: 'not deployed';
}

export interface StatusView {
  deployed: true;
  tripwire: string;
  source: 'env' | 'proofs';
  latestLedger: number;
  status: FleetStatus;
  pending: PendingPatch | null;
  config: TripwireConfig;
  tagHash: string | null;
  identical: boolean;
  versions: number[];
  /** OpenZeppelin Ownable owner (get_owner); null if renounced. */
  owner: string | null;
  /** Plain-Wasm frozen-build instance that keeps the frozen code alive. */
  sentinel: string;
  /** liveUntilLedgerSeq of the tripwire instance, tag entry, code and every pool instance. */
  ttl: TtlReport;
}

/** Value per share as num/den, U256 values as decimal strings. */
export interface HealthView {
  num: string;
  den: string;
}

export interface SnapView {
  reserveA: string;
  reserveB: string;
  totalShares: string;
}

export interface PoolView {
  address: string;
  index: number;
  role: 'decoy' | 'production';
  executable: Executable | null;
  /** Instance executable is ExternalRef(tripwire, config.tag), so it follows every repoint. */
  followsTag: boolean;
  resolvedHash: string | null;
  version: number | null;
  /** Raw reserves and share supply from state(). */
  state: SnapView | null;
  /** decoy_health(): the value the tripwire checkpoints and compares. */
  health: HealthView | null;
  checkpoint: HealthView | null;
  /** OpenZeppelin Pausable read: true once the tag points at the frozen build. */
  paused: boolean | null;
  breached: boolean | null;
  liveUntilLedgerSeq: number | null;
  error: string | null;
}

export interface FleetView {
  deployed: true;
  tripwire: string;
  tag: { owner: string; name: string };
  tagHash: string | null;
  latestLedger: number;
  status: FleetStatus;
  sentinel: string;
  ttl: TtlReport;
  pools: PoolView[];
}

export interface CommitmentView {
  tripwire: string;
  commitment: string;
  /** Ledger at which the commitment was recorded, if it is live on chain. */
  committedAt: number | null;
}

/** What the HTTP layer needs from the chain. Tests inject a fake. */
export interface ChainReader {
  status(): Promise<StatusView | NotDeployedView>;
  fleet(): Promise<FleetView | NotDeployedView>;
  commitment(hunter: string, exploit: string, saltHex: string): Promise<CommitmentView>;
  verify(): Promise<VerifyView | NotDeployedView>;
}

const NOT_DEPLOYED: NotDeployedView = { deployed: false, status: 'not deployed' };

const healthView = (h: Health): HealthView => ({ num: h[0].toString(), den: h[1].toString() });

const snapView = (s: Snap): SnapView => ({
  reserveA: s[0].toString(),
  reserveB: s[1].toString(),
  totalShares: s[2].toString(),
});

/** Runs `fn` over `items` with at most `limit` in flight; public RPC rate limits bursts. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>) {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const publicReason = (err: unknown) =>
  err instanceof ContractCallError ? err.message : 'read failed';

export class StellarChain implements ChainReader {
  private readonly cache: TtlCache;
  private readonly tripwires = new Map<string, Tripwire>();

  constructor(
    private readonly soroban: Soroban,
    private readonly deployments: DeploymentSource,
    private readonly log: Logger,
    cacheTtlMs: number,
    private readonly readDeadlineMs = 10_000,
    cacheStaleMs = 0,
  ) {
    this.cache = new TtlCache(cacheTtlMs, Date.now, 1_000, cacheStaleMs);
  }

  private tripwire(id: string): Tripwire {
    let t = this.tripwires.get(id);
    if (!t) {
      t = new Tripwire(this.soroban, id);
      this.tripwires.set(id, t);
    }
    return t;
  }

  /**
   * Fails the request after the deadline instead of waiting out RPC retries. The
   * shared load keeps running and warms the cache for the next caller.
   */
  private async deadline<T>(load: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PublicError(504, 'RPC_TIMEOUT', 'Stellar RPC is slow, try again shortly')),
        this.readDeadlineMs,
      );
    });
    try {
      return await Promise.race([load, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Logs the real cause; clients only ever see a PublicError. */
  private async guard<T>(what: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PublicError) throw err;
      this.log.error({ err, what }, 'chain read failed');
      // The contract answered but rejected the call: say which call, not "RPC down".
      if (err instanceof ContractCallError) {
        throw new PublicError(502, 'CONTRACT_READ_FAILED', `Tripwire read failed: ${err.message}`);
      }
      throw upstreamFailed();
    }
  }

  async status(): Promise<StatusView | NotDeployedView> {
    const d = this.deployments.current();
    if (!d) return NOT_DEPLOYED;
    return this.deadline(
      this.cache.get(`status:${d.tripwireId}`, () =>
        this.guard('status', async () => {
          const tw = this.tripwire(d.tripwireId);
          const [status, pending, config, tagHash, identical, versions, owner, pools, sentinel] =
            await Promise.all([
              tw.status(),
              tw.pending(),
              tw.config(),
              tw.tagHash(),
              tw.identical(),
              tw.versions(),
              tw.owner(),
              tw.fleet(),
              tw.sentinel(),
            ]);
          const ttl = await ttlReport(this.soroban, d.tripwireId, pools, config.tag, sentinel);
          return {
            deployed: true as const,
            tripwire: d.tripwireId,
            source: d.source,
            latestLedger: ttl.latestLedger,
            status,
            pending,
            config,
            tagHash,
            identical,
            versions,
            owner,
            sentinel,
            ttl,
          };
        }),
      ),
    );
  }

  async fleet(): Promise<FleetView | NotDeployedView> {
    const d = this.deployments.current();
    if (!d) return NOT_DEPLOYED;
    return this.deadline(
      this.cache.get(`fleet:${d.tripwireId}`, () =>
        this.guard('fleet', async () => {
          const tw = this.tripwire(d.tripwireId);
          const [pools, config, status, tagHash, sentinel, latestLedger] = await Promise.all([
            tw.fleet(),
            tw.config(),
            tw.status(),
            tw.tagHash(),
            tw.sentinel(),
            this.soroban.latestLedger(),
          ]);
          const [instances, ttl, versions] = await Promise.all([
            this.soroban.instances(pools),
            ttlReport(this.soroban, d.tripwireId, pools, config.tag, sentinel),
            tw.versions().catch((err: unknown) => {
              this.log.warn({ err }, 'versions() failed');
              return null;
            }),
          ]);

          const refs = new Map<string, Promise<string | null>>();
          const resolve = (owner: string, tag: string) => {
            const k = `${owner}/${tag}`;
            if (!refs.has(k)) {
              refs.set(
                k,
                this.soroban.resolveRef(owner, tag).catch((err: unknown) => {
                  this.log.warn({ err, owner, tag }, 'tag resolution failed');
                  return null;
                }),
              );
            }
            return refs.get(k) as Promise<string | null>;
          };

          const views = await mapLimit(pools, 4, async (address, index): Promise<PoolView> => {
            const inst = instances.get(address) ?? null;
            const exe = inst?.executable ?? null;
            const followsTag =
              exe?.type === 'externalRef' && exe.owner === d.tripwireId && exe.tag === config.tag;
            const view: PoolView = {
              address,
              index,
              role: index === 0 ? 'decoy' : 'production',
              executable: exe,
              followsTag,
              resolvedHash: null,
              // versions() reports 0 for a pool that cannot answer.
              version: versions?.[index] || null,
              state: null,
              health: null,
              checkpoint: null,
              paused: null,
              breached: null,
              liveUntilLedgerSeq: inst?.liveUntilLedgerSeq ?? null,
              error: inst ? null : 'instance entry not found (archived or missing)',
            };
            const [hash, state, health, ckpt, paused, isBreached] = await Promise.allSettled([
              exe?.type === 'externalRef'
                ? resolve(exe.owner, exe.tag)
                : Promise.resolve(exe?.type === 'wasm' ? exe.hash : null),
              poolState(this.soroban, address),
              poolHealth(this.soroban, address),
              tw.checkpoint(address),
              poolPaused(this.soroban, address),
              tw.isBreached(address),
            ]);
            if (hash.status === 'fulfilled') view.resolvedHash = hash.value;
            if (state.status === 'fulfilled') view.state = snapView(state.value);
            if (health.status === 'fulfilled') view.health = healthView(health.value);
            if (ckpt.status === 'fulfilled') view.checkpoint = healthView(ckpt.value);
            if (paused.status === 'fulfilled') view.paused = paused.value;
            if (isBreached.status === 'fulfilled') view.breached = isBreached.value;
            const failed = [state, health, ckpt, paused, isBreached].find(
              (r) => r.status === 'rejected',
            );
            if (failed?.status === 'rejected') {
              this.log.warn({ err: failed.reason, pool: address }, 'pool read failed');
              view.error ??= publicReason(failed.reason);
            }
            return view;
          });

          return {
            deployed: true as const,
            tripwire: d.tripwireId,
            tag: { owner: d.tripwireId, name: config.tag },
            tagHash,
            latestLedger,
            status,
            sentinel,
            ttl,
            pools: views,
          };
        }),
      ),
    );
  }

  async commitment(hunter: string, exploit: string, saltHex: string): Promise<CommitmentView> {
    const d = this.deployments.current();
    if (!d) throw notDeployed();
    const key = `commit:${d.tripwireId}:${hunter}:${exploit}:${saltHex}`;
    return this.deadline(
      this.cache.get(key, () =>
        this.guard('commitment', async () => {
          const tw = this.tripwire(d.tripwireId);
          const commitment = await tw.commitmentOf(hunter, exploit, saltHex);
          const committedAt = await tw.committedAt(commitment);
          return { tripwire: d.tripwireId, commitment, committedAt };
        }),
      ),
    );
  }

  /** Live chain state against the Stellar Registry and this repo's build hashes. */
  async verify(): Promise<VerifyView | NotDeployedView> {
    const d = this.deployments.current();
    if (!d) return NOT_DEPLOYED;
    return this.deadline(
      this.cache.get(`verify:${d.tripwireId}`, () =>
        this.guard('verify', async () => {
          const tw = this.tripwire(d.tripwireId);
          const proofs = this.deployments.proofs();
          const governance = sourceGovernance(proofs);
          const [config, status, tagHash, pools, sentinel, latestLedger, owner] = await Promise.all(
            [
              tw.config(),
              tw.status(),
              tw.tagHash(),
              tw.fleet(),
              tw.sentinel(),
              this.soroban.latestLedger(),
              tw.owner(),
            ],
          );
          const ownerContract = owner?.startsWith('C') ? [owner] : [];
          const [instances, registryLatest, ownerThreshold] = await Promise.all([
            this.soroban.instances([d.tripwireId, sentinel, ...pools, ...ownerContract]),
            this.registryLatest(config.registry, config.registryName),
            governance ? this.threshold(governance.thresholdPolicy, governance.account) : null,
          ]);
          const twExe = instances.get(d.tripwireId)?.executable ?? null;
          const [tripwireMeta, tagMeta] = await Promise.all([
            this.wasmMeta(twExe?.type === 'wasm' ? twExe.hash : null),
            this.wasmMeta(tagHash),
          ]);
          return verifyChecks({
            tripwire: d.tripwireId,
            latestLedger,
            status,
            config,
            tagHash,
            tripwireExe: twExe,
            sentinelExe: instances.get(sentinel)?.executable ?? null,
            pools: pools.map((address) => ({
              address,
              exe: instances.get(address)?.executable ?? null,
            })),
            registryLatest,
            source: sourceHashes(proofs),
            release: sourceRelease(proofs),
            tripwireMeta,
            tagMeta,
            governance,
            owner,
            ownerExe: owner ? (instances.get(owner)?.executable ?? null) : null,
            ownerThreshold,
          });
        }),
      ),
    );
  }

  /** OpenZeppelin threshold policy `get_threshold(0, account)` for the default rule; null on a contract error. */
  private async threshold(policy: string, account: string): Promise<number | null> {
    try {
      const ret = await this.soroban.simulate(
        policy,
        'get_threshold',
        [nativeToScVal(0, { type: 'u32' }), nativeToScVal(Address.fromString(account))],
        {},
      );
      return Number(scValToNative(ret));
    } catch (err) {
      if (!(err instanceof ContractCallError)) throw err;
      this.log.warn({ err, policy, account }, 'threshold read failed');
      return null;
    }
  }

  /** contractmetav0 of an uploaded Wasm; null when the code is missing or unparsable. */
  private async wasmMeta(hash: string | null): Promise<ContractMeta | null> {
    if (!hash) return null;
    const code = await this.soroban.code(hash);
    if (!code) return null;
    try {
      return contractMeta(code);
    } catch (err) {
      this.log.warn({ err, hash }, 'contract meta unreadable');
      return null;
    }
  }

  /** Registry `fetch_hash(name, None)`; an unpublished name reads as null, like the tripwire's gate. */
  private async registryLatest(registry: string, name: string): Promise<string | null> {
    try {
      const ret = await this.soroban.simulate(
        registry,
        'fetch_hash',
        [nativeToScVal(name, { type: 'string' }), xdr.ScVal.scvVoid()],
        {},
      );
      return Buffer.from(scValToNative(ret) as Uint8Array).toString('hex');
    } catch (err) {
      if (!(err instanceof ContractCallError)) throw err;
      this.log.warn({ err, registry, name }, 'registry fetch_hash failed');
      return null;
    }
  }
}
