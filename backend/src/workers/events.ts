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

export function createEventsIndexer({ deployments, soroban, store, sink, log, now = Date.now }: EventsDeps) {
  let fleet: { tripwire: string; ids: string[]; at: number } | null = null;
  const backfilled = new Set<string>();
  // Members named by membership events stay in the filters after rotate_decoy drops them
  // from fleet(); otherwise their old fleet_deployed makes every run rewind to the same ledger.
  const pastMembers = new Map<string, Set<string>>();
  const rememberMembers = (tripwire: string, e: DecodedEvent) => {
    const past = pastMembers.get(tripwire) ?? new Set<string>();
    for (const a of addedMembers(e)) past.add(a);
    pastMembers.set(tripwire, past);
  };

  /**
   * Events indexed before alerting existed (or before a crash) get their alerts once. It also
   * reloads past members, so a fresh process (a new Workers isolate) does not rewind again.
   */
  const backfill = async (tripwire: string) => {
    if (backfilled.has(tripwire)) return;
    const events = await store.eventsOf(tripwire, BACKFILL_LIMIT);
    for (const e of events) if (MEMBERSHIP_EVENTS.has(e.kind)) rememberMembers(tripwire, e);
    sink.deliver(await store.recordAlerts(alertsForEvents(events, now())));
    backfilled.add(tripwire);
  };

  /**
   * Repudiate.1.M.1. Runs only once the indexer has passed the ledger of the
   * read, so any fleet_frozen or patch_applied that explains a change is stored.
   */
  const checkTag = async (tripwire: string, read: TagRead) => {
    const id = `taghash:${tripwire}`;
    const prev = await store.cursor(id);
    if (prev) {
      const before: TagRead = { hash: prev.value || null, ledger: prev.ledger };
      if (read.ledger <= before.ledger) return;
      const explaining =
        before.hash === read.hash ? 0 : await store.countEvents(tripwire, TAG_SETTERS, before.ledger, read.ledger);
      const alert = tagChangeAlert(tripwire, before, read, explaining, new Date(now()));
      if (alert) sink.deliver(await store.recordAlerts([alert]));
    }
    await store.setCursor(id, read.hash ?? '', read.ledger);
  };

  const contractIds = async (tripwireId: string) => {
    if (!fleet || fleet.tripwire !== tripwireId || Date.now() - fleet.at > FLEET_TTL_MS) {
      const pools = await new Tripwire(soroban, tripwireId).fleet();
      const past = [...(pastMembers.get(tripwireId) ?? [])].filter((p) => !pools.includes(p));
      fleet = { tripwire: tripwireId, ids: [tripwireId, ...pools, ...past], at: Date.now() };
    }
    return fleet.ids;
  };

  return async (): Promise<void> => {
    const d = deployments.current();
    if (!d) return;
    const cursorId = `events:${d.tripwireId}`;
    // Before the filters are built: it seeds the past members they include.
    await backfill(d.tripwireId);
    const ids = await contractIds(d.tripwireId);
    let filters = buildFilters(ids);
    if (filters.length > MAX_FILTERS) {
      log.warn({ contracts: ids.length }, 'events: more contracts than one getEvents call allows');
      filters = filters.slice(0, MAX_FILTERS);
    }
    const spec = await soroban.spec(d.tripwireId);
    // One cheap read per tick, taken before paging so the indexer passes its ledger.
    const tag = await new Tripwire(soroban, d.tripwireId).tagHashAt().catch((err: unknown) => {
      log.warn({ err }, 'events: tag_hash read failed, skipping Repudiate.1.M.1 this tick');
      return null;
    });
    let indexedTo = -1;

    const [row, health] = await Promise.all([
      store.cursor(cursorId),
      withRetry(() => soroban.server.getHealth()),
    ]);
    const from = resumePoint(row, health.oldestLedger, d.deployLedger);
    if ('gap' in from && from.gap) {
      log.warn(
        { tripwire: d.tripwireId, cursorLedger: row?.ledger, oldestLedger: health.oldestLedger },
        'events: resume point is outside RPC retention, older events are not cached',
      );
    }

    let req: rpc.Api.GetEventsRequest =
      'cursor' in from
        ? { filters, cursor: from.cursor, limit: PAGE }
        : { filters, startLedger: from.startLedger, limit: PAGE };

    for (let page = 0; page < MAX_PAGES_PER_TICK; page++) {
      const res = await withRetry(() => soroban.server.getEvents(req));
      const decoded = res.events.map((e) => decodeEvent(rawEventFrom(e), d.tripwireId, spec));
      // A new member's events may sit later in this page or ledger, outside today's
      // filters. Rewind to the start of that ledger and let the next run refetch the
      // fleet; it then sees the member and passes, so this cannot loop.
      const change = decoded.find((e) => addedMembers(e).some((a) => !ids.includes(a)));
      const alerts = alertsForEvents(decoded, now());
      if (change) {
        rememberMembers(d.tripwireId, change);
        sink.deliver(await store.append(decoded, cursorId, cursorBefore(change.ledger), change.ledger - 1, alerts));
        fleet = null;
        log.info({ ledger: change.ledger, kind: change.kind }, 'events: fleet changed, rescanning with new filters');
        break;
      }
      const ledger = cursorLedger(res.cursor);
      sink.deliver(await store.append(decoded, cursorId, res.cursor, ledger, alerts));
      indexedTo = ledger;
      if (decoded.length) {
        log.info({ count: decoded.length, kinds: [...new Set(decoded.map((e) => e.kind))] }, 'events: indexed');
      }
      if (decoded.some((e) => MEMBERSHIP_EVENTS.has(e.kind))) fleet = null;
      // An empty page does not mean caught up: the scan window may have ended first.
      if (res.events.length < PAGE && ledger >= res.latestLedger) break;
      req = { filters, cursor: res.cursor, limit: PAGE };
    }
    if (tag && indexedTo >= tag.ledger) await checkTag(d.tripwireId, tag);
  };
}
