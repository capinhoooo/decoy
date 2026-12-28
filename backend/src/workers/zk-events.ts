import type { rpc } from '@stellar/stellar-sdk';
import type { ZkConfig } from '../config.ts';
import type { Logger } from '../lib/logger.ts';
import { rawEventFrom } from '../lib/stellar/events.ts';
import { withRetry } from '../lib/stellar/rpc.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { decodeZkEvent } from '../lib/stellar/zk-events.ts';
import type { WorkerStore } from '../services/events-store.ts';
import { cursorLedger, resumePoint } from './events.ts';

const PAGE = 200;
// The RPC scans at most 10,000 ledgers per call, so a 7 day catch-up takes ~13 pages.
const MAX_PAGES_PER_TICK = 20;

/** Separate from the fleet's `events:<tripwire>` row, so neither can move the other. */
export const zkCursorId = (claimerId: string) => `zk-events:${claimerId}`;

interface ZkEventsDeps {
  zk: ZkConfig;
  /** Claimer deploy ledger from proofs/zk.json, used when ZK_START_LEDGER is unset. */
  deployLedger: number | null;
  soroban: Soroban;
  store: WorkerStore;
  log: Logger;
}

/**
 * Copies the claimer's events into Postgres so they outlive the RPC's 7 day retention.
 * No alerts, no fleet lookups: the rows are keyed `zk:<claimer>` and only /v1/zk reads them.
 * A malformed event throws before its page is stored, so the cursor never skips it.
 */
export function createZkEventsIndexer({ zk, deployLedger, soroban, store, log }: ZkEventsDeps) {
  const cursorId = zkCursorId(zk.claimerId);
  const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [zk.claimerId] }];
  const start = zk.startLedger ?? deployLedger;

  return async (): Promise<void> => {
    const [row, health] = await Promise.all([
      store.cursor(cursorId),
      withRetry(() => soroban.server.getHealth()),
    ]);
    const from = resumePoint(row, health.oldestLedger, start);
    if ('gap' in from && from.gap) {
      log.warn(
        { claimer: zk.claimerId, cursorLedger: row?.ledger, oldestLedger: health.oldestLedger },
        'zk events: resume point is outside RPC retention, older claimer events are not cached',
      );
    }
    let req: rpc.Api.GetEventsRequest =
      'cursor' in from
        ? { filters, cursor: from.cursor, limit: PAGE }
        : { filters, startLedger: from.startLedger, limit: PAGE };

    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const res = await withRetry(() => soroban.server.getEvents(req));
      const decoded = res.events.map((e) => decodeZkEvent(rawEventFrom(e), zk.claimerId));
      const ledger = cursorLedger(res.cursor);
      await store.append(decoded, cursorId, res.cursor, ledger);
      if (decoded.length) {
        log.info({ count: decoded.length, kinds: [...new Set(decoded.map((e) => e.kind))] }, 'zk events: indexed');
      }
      // An empty page does not mean caught up: the scan window may have ended first.
      if (res.events.length < PAGE && ledger >= res.latestLedger) break;
      req = { filters, cursor: res.cursor, limit: PAGE };
    }
  };
}

/**
 * Runs the claimer pass after the fleet's pass, even when that one fails. The claimer pass
 * never throws, so it cannot mask the fleet's error or block what runs after.
 */
export function withZkPass(main: () => Promise<void>, zk: (() => Promise<void>) | null, log: Logger) {
  if (!zk) return main;
  return async (): Promise<void> => {
    try {
      await main();
    } finally {
      await zk().catch((err: unknown) =>
        log.error({ err, alert: 'ZK_EVENTS_FAILED' }, 'zk events: indexer pass failed'),
      );
    }
  };
}
