import type { DeploymentSource } from '../lib/deployment.ts';
import type { Logger } from '../lib/logger.ts';
import type { DecodedEvent } from '../lib/stellar/events.ts';
import { GithubError, type FiledReport, type ReportInput, type Severity } from './client.ts';
import { buildReport, isAddress, isHash } from './report.ts';

export type ReportStatus = 'pending' | 'sending' | 'filed' | 'unknown';

export interface ReportRow {
  claimTx: string;
  tripwire: string;
  eventId: string;
  status: ReportStatus;
  attempts: number;
  nextAttemptAt: Date;
}

/** Persistence for reports, keyed by claim tx hash so one claim files at most once. */
export interface ReportStore {
  /** The tripwire's own `claimed` events at or after `since`, oldest first. */
  recentClaims(tripwire: string, since: Date, limit: number): Promise<DecodedEvent[]>;
  /** Inserts rows whose claim tx has none yet; returns how many were new. */
  enqueue(rows: { claimTx: string; tripwire: string; eventId: string }[]): Promise<number>;
  /** Due rows of one tripwire: deployments may share a database but file to different repos. */
  due(now: Date, limit: number, tripwire: string): Promise<ReportRow[]>;
  /** pending -> sending and attempts + 1; false when another run took the row. */
  begin(claimTx: string): Promise<boolean>;
  filed(claimTx: string, r: FiledReport): Promise<void>;
  /** sending -> pending, retried at `next`. */
  retry(claimTx: string, error: string, next: Date): Promise<void>;
  /** sending -> unknown: GitHub may hold the report, so it is never sent again automatically. */
  unknown(claimTx: string, error: string): Promise<void>;
  /** Moves a tripwire's rows stuck in sending since before `before` to unknown; returns their claim txs. */
  expireSending(before: Date, tripwire: string): Promise<string[]>;
  txEvents(tripwire: string, txHash: string): Promise<DecodedEvent[]>;
}

export interface ReportSender {
  createReport(r: ReportInput): Promise<FiledReport>;
}

export interface ReporterDeps {
  store: ReportStore;
  client: ReportSender;
  deployments: DeploymentSource;
  /** Wasm hash of a contract, best effort. */
  wasmOf: (contractId: string) => Promise<string | null>;
  log: Logger;
  repo: string;
  severity: Severity;
  maxAgeSec: number;
  isTestnet: boolean;
  now?: () => number;
}

// PVR allows a reporter 5 reports per repo per 24 h; claims are rare, so a few per run is plenty.
const MAX_PER_RUN = 3;
const CLAIM_SCAN = 20;
// Longer than any run (10 s request timeout), so a live run never loses its lease.
const LEASE_MS = 10 * 60_000;
const MIN_RUN_GAP_MS = 60_000;
const BACKOFF_BASE_MS = 60_000;
const BACKOFF_MAX_MS = 6 * 3_600_000;

export function backoffMs(attempts: number, retryAfterSec: number | null): number {
  const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return Math.max(exp, (retryAfterSec ?? 0) * 1000);
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/**
 * Files one private vulnerability report per successful claim. Never throws:
 * every failure is logged and either retried later or parked as `unknown`.
 */
export class GithubReporter {
  private lastRun = -Infinity;
  private readonly now: () => number;

  constructor(private readonly d: ReporterDeps) {
    this.now = d.now ?? Date.now;
  }

  async run(): Promise<void> {
    if (this.now() - this.lastRun < MIN_RUN_GAP_MS) return;
    this.lastRun = this.now();
    try {
      const dep = this.d.deployments.current();
      if (!dep) return;
      await this.expireLeases(dep.tripwireId);
      await this.enqueue(dep.tripwireId);
      for (const row of await this.d.store.due(new Date(this.now()), MAX_PER_RUN, dep.tripwireId)) await this.file(row);
    } catch (err) {
      this.d.log.error({ alert: 'GITHUB_REPORT_FAILED', error: message(err) }, 'github report: run failed, retrying next run');
    }
  }

  private async expireLeases(tripwire: string): Promise<void> {
    for (const claimTx of await this.d.store.expireSending(new Date(this.now() - LEASE_MS), tripwire)) {
      this.d.log.error(
        { alert: 'GITHUB_REPORT_UNCONFIRMED', claimTx, repo: this.d.repo },
        'github report: a run died mid request; check the repo for this tx before re-queueing',
      );
    }
  }

  private async enqueue(tripwire: string): Promise<void> {
    const since = new Date(this.now() - this.d.maxAgeSec * 1000);
    const claims = (await this.d.store.recentClaims(tripwire, since, CLAIM_SCAN)).filter(
      (e) => e.kind === 'claimed' && e.contract === tripwire && isHash(e.txHash),
    );
    if (!claims.length) return;
    const added = await this.d.store.enqueue(claims.map((e) => ({ claimTx: e.txHash, tripwire, eventId: e.id })));
    if (added) this.d.log.info({ added, repo: this.d.repo }, 'github report: claims queued');
  }

  private async file(row: ReportRow): Promise<void> {
    const attempt = row.attempts + 1;
    if (!(await this.d.store.begin(row.claimTx))) return;
    const ctx = { claimTx: row.claimTx, repo: this.d.repo, attempt };

    let report: ReportInput;
    try {
      const txEvents = await this.d.store.txEvents(row.tripwire, row.claimTx);
      const claimed = txEvents.find((e) => e.id === row.eventId);
      if (!claimed) throw new Error('claimed event is no longer indexed');
      const exploit = claimed.data.exploit;
      const exploitWasm = isAddress(exploit)
        ? await this.d.wasmOf(exploit).catch((err: unknown) => {
            this.d.log.warn({ ...ctx, error: message(err) }, 'github report: exploit wasm hash unavailable');
            return null;
          })
        : null;
      report = { ...buildReport({ claimed, txEvents, exploitWasm, isTestnet: this.d.isTestnet }), severity: this.d.severity };
    } catch (err) {
      await this.retry(row, attempt, err);
      return;
    }

    let filed: FiledReport;
    try {
      filed = await this.d.client.createReport(report);
    } catch (err) {
      if (err instanceof GithubError && err.ambiguous) {
        await this.d.store.unknown(row.claimTx, message(err));
        this.d.log.error(
          { ...ctx, alert: 'GITHUB_REPORT_UNCONFIRMED', status: err.status, requestId: err.requestId, error: message(err) },
          'github report: outcome unknown, not retrying; check the repo for this tx',
        );
      } else {
        await this.retry(row, attempt, err);
      }
      return;
    }

    try {
      await this.d.store.filed(row.claimTx, filed);
      this.d.log.info({ ...ctx, ghsaId: filed.ghsaId, url: filed.htmlUrl }, 'github report: filed');
    } catch (err) {
      // The row stays in sending and its lease expires to unknown: never filed twice.
      this.d.log.error(
        { ...ctx, alert: 'GITHUB_REPORT_UNCONFIRMED', ghsaId: filed.ghsaId, error: message(err) },
        'github report: filed on GitHub but not recorded',
      );
    }
  }

  private async retry(row: ReportRow, attempt: number, err: unknown): Promise<void> {
    const gh = err instanceof GithubError ? err : null;
    const next = new Date(this.now() + backoffMs(attempt, gh?.retryAfterSec ?? null));
    await this.d.store.retry(row.claimTx, message(err), next);
    this.d.log.error(
      {
        claimTx: row.claimTx,
        repo: this.d.repo,
        attempt,
        alert: 'GITHUB_REPORT_FAILED',
        status: gh?.status ?? null,
        requestId: gh?.requestId ?? null,
        error: message(err),
        nextAttemptAt: next.toISOString(),
      },
      'github report: failed, will retry',
    );
  }
}
