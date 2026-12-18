import { ttlAlert } from '../alerts/rules.ts';
import type { AlertSink } from '../alerts/sink.ts';
import type { DeploymentSource } from '../lib/deployment.ts';
import type { Logger } from '../lib/logger.ts';
import type { KeeperKey } from '../lib/stellar/keeper-key.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { Tripwire } from '../lib/stellar/tripwire.ts';
import { ttlReport, type TtlReport } from '../lib/stellar/ttl.ts';
import type { WorkerStore } from '../services/events-store.ts';

/** The contract extends TTLs only when under 1 day remains (tripwire TTL_THRESHOLD). */
export const DAY_LEDGERS = 17_280;
const URGENT_RETRY_MS = 60 * 60_000;

export interface BumpDecision {
  bump: boolean;
  reason: 'schedule' | 'ttl_low' | 'not_due';
}

/**
 * Bump on the 6 h schedule, or early when an entry is inside the contract's
 * 1 day threshold, but not more than hourly for the early case.
 */
export function shouldBump(
  lastBumpAt: Date | null,
  now: number,
  intervalSec: number,
  minLedgersLeft: number | null,
): BumpDecision {
  const since = lastBumpAt ? now - lastBumpAt.getTime() : Infinity;
  if (since >= intervalSec * 1_000) return { bump: true, reason: 'schedule' };
  if (minLedgersLeft !== null && minLedgersLeft < DAY_LEDGERS && since >= URGENT_RETRY_MS) {
    return { bump: true, reason: 'ttl_low' };
  }
  return { bump: false, reason: 'not_due' };
}

interface KeepaliveDeps {
  deployments: DeploymentSource;
  soroban: Soroban;
  key: KeeperKey;
  store: WorkerStore;
  intervalSec: number;
  sink: AlertSink;
  log: Logger;
}

