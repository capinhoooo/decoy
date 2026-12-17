import type { rpc } from '@stellar/stellar-sdk';
import { alertsForEvents, tagChangeAlert, type TagRead } from '../alerts/rules.ts';
import type { AlertSink } from '../alerts/sink.ts';
import type { DeploymentSource } from '../lib/deployment.ts';
import type { Logger } from '../lib/logger.ts';
import { decodeEvent, rawEventFrom, type DecodedEvent } from '../lib/stellar/events.ts';
import { withRetry } from '../lib/stellar/rpc.ts';
import type { Soroban } from '../lib/stellar/soroban.ts';
import { Tripwire } from '../lib/stellar/tripwire.ts';
import type { WorkerStore } from '../services/events-store.ts';

/** getEvents accepts at most 5 filters of at most 5 contract ids each. */
const IDS_PER_FILTER = 5;
const MAX_FILTERS = 5;
const PAGE = 200;
// RPC scans at most 10,000 ledgers per call (measured), so a 7 day catch-up takes ~13 pages.
const MAX_PAGES_PER_TICK = 20;
const FLEET_TTL_MS = 60_000;
const MEMBERSHIP_EVENTS = new Set(['fleet_deployed', 'decoy_rotated']);
/** The only tripwire events that may legitimately repoint the tag. */
const TAG_SETTERS = ['fleet_frozen', 'patch_applied'];
const BACKFILL_LIMIT = 10_000;

export function buildFilters(contractIds: string[]): rpc.Api.EventFilter[] {
  const filters: rpc.Api.EventFilter[] = [];
  for (let i = 0; i < contractIds.length; i += IDS_PER_FILTER) {
    filters.push({ type: 'contract', contractIds: contractIds.slice(i, i + IDS_PER_FILTER) });
  }
  return filters;
}

/** Ledger a getEvents cursor points at: the high 32 bits of its TOID. */
export function cursorLedger(cursor: string): number {
  const toid = cursor.split('-')[0];
  if (!toid || !/^[0-9]+$/.test(toid)) throw new Error(`unexpected cursor ${cursor}`);
  return Number(BigInt(toid) >> 32n);
}

/** A cursor just before `ledger`: the next getEvents starts at that ledger's first event. */
export function cursorBefore(ledger: number): string {
  return `${((BigInt(ledger) << 32n) - 1n).toString().padStart(19, '0')}-4294967295`;
}

/** Contracts a membership event brings into the fleet. */
export function addedMembers(e: DecodedEvent): string[] {
  if (e.kind === 'fleet_deployed' && Array.isArray(e.data.pools)) return e.data.pools as string[];
  if (e.kind === 'decoy_rotated' && typeof e.data.new === 'string') return [e.data.new];
  return [];
}

/**
 * Where to resume: the stored cursor if RPC still retains its ledger, else the
 * later of the oldest retained ledger and the tripwire deploy ledger.
 */
export function resumePoint(
  cursor: { value: string; ledger: number } | null,
  oldestLedger: number,
  deployLedger: number | null,
): { cursor: string } | { startLedger: number; gap: boolean } {
  if (cursor && cursor.ledger >= oldestLedger) return { cursor: cursor.value };
  return {
    startLedger: Math.max(oldestLedger, deployLedger ?? oldestLedger),
    gap: cursor !== null || (deployLedger !== null && deployLedger < oldestLedger),
  };
}

interface EventsDeps {
  deployments: DeploymentSource;
  soroban: Soroban;
  store: WorkerStore;
  sink: AlertSink;
  log: Logger;
  now?: () => number;
}

