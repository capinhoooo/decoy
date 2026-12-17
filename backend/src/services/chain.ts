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

