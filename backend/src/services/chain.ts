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

