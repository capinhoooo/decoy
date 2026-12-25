import { ttlAlert } from '../alerts/rules.ts';
import type { AlertSink } from '../alerts/sink.ts';
import type { DeploymentSource } from '../lib/deployment.ts';
import type { Logger } from '../lib/logger.ts';
import type { KeeperKey } from '../lib/stellar/keeper-key.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { Tripwire } from '../lib/stellar/tripwire.ts';
import { ttlReport, type TtlReport } from '../lib/stellar/ttl.ts';
import {
  GOVERNANCE_EXTEND_TO,
  governanceIds,
  governanceTtl,
  shouldExtendGovernance,
} from '../lib/stellar/governance-ttl.ts';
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

/**
 * Calls the permissionless bump(). With TTLs capped at 7 days this is what keeps
 * the fleet callable, so failures are logged at error level with an alert tag.
 * The last success lives in the Cursor table so restarts do not add paid bumps.
 */
export function createKeepalive({
  deployments,
  soroban,
  key,
  store,
  intervalSec,
  sink,
  log,
}: KeepaliveDeps) {
  let failures = 0;

  /** The owner's account, policy and verifiers: bump() does not reach them. */
  const extendGovernance = async () => {
    const ids = governanceIds(deployments.proofs());
    if (!ids.length) return;
    try {
      const ttl = await governanceTtl(soroban, ids);
      if (ttl.missing.length) {
        log.error(
          { alert: 'GOVERNANCE_ARCHIVED', missing: ttl.missing },
          'KEEPALIVE: owner dependencies are archived; owner actions need a RestoreFootprint first',
        );
      }
      if (!shouldExtendGovernance(ttl)) return;
      const signer = await key.get();
      if (!signer) return;
      const tx = await soroban.extendTtl(signer, ttl.keys, GOVERNANCE_EXTEND_TO);
      log.info(
        { ids, minLedgersLeft: ttl.minLedgersLeft, extendTo: GOVERNANCE_EXTEND_TO, ...tx },
        'keepalive: owner dependencies extended',
      );
    } catch (err) {
      log.error(
        { alert: 'GOVERNANCE_KEEPALIVE_FAILED', err, ids },
        'KEEPALIVE: owner dependencies were not extended',
      );
    }
  };

  return async (): Promise<void> => {
    const d = deployments.current();
    if (!d) return;
    const id = `keepalive:${d.tripwireId}`;
    const tw = new Tripwire(soroban, d.tripwireId);
    let report: TtlReport | null = null;
    try {
      const [pools, config, sentinel] = await Promise.all([tw.fleet(), tw.config(), tw.sentinel()]);
      report = await ttlReport(soroban, d.tripwireId, pools, config.tag, sentinel);
      // DoS.2.M.1: alert alongside the early bump that shouldBump schedules below.
      const low = ttlAlert(d.tripwireId, report, new Date());
      if (low) sink.deliver(await store.recordAlerts([low]));
      if (report.missing.length) {
        log.error(
          { alert: 'TTL_ARCHIVED', missing: report.missing },
          'KEEPALIVE: entries are archived or missing; bump cannot restore them, a RestoreFootprint is needed',
        );
      }
    } catch (err) {
      log.warn({ err }, 'keepalive: TTL read failed, deciding on schedule only');
    }

    await extendGovernance();

    const last = await store.cursor(id);
    const decision = shouldBump(
      last?.updatedAt ?? null,
      Date.now(),
      intervalSec,
      report?.minLedgersLeft ?? null,
    );
    if (!decision.bump) return;

    try {
      const signer = await key.get();
      if (!signer) return;
      const tx = await tw.bump(signer);
      await store.setCursor(id, tx.hash, tx.ledger);
      failures = 0;
      log.info(
        {
          tripwire: d.tripwireId,
          reason: decision.reason,
          minLedgersLeft: report?.minLedgersLeft,
          ...tx,
        },
        'keepalive: bump confirmed',
      );
    } catch (err) {
      failures++;
      log.error(
        {
          alert: 'KEEPALIVE_FAILED',
          err,
          tripwire: d.tripwireId,
          consecutiveFailures: failures,
          minLedgersLeft: report?.minLedgersLeft,
        },
        'KEEPALIVE FAILED: bump() did not land; fleet entries expire if this persists',
      );
    }
  };
}
