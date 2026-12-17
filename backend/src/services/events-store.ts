import type { AlertInput } from '../alerts/rules.ts';
import type { PrismaClient } from '../lib/prisma.ts';
import type { DecodedEvent } from '../lib/stellar/events.ts';

export interface EventQuery {
  tripwire: string;
  kind?: string;
  limit: number;
  /** Event id to page backwards from (exclusive). */
  before?: string;
}

export interface StoredEvent {
  id: string;
  contract: string;
  kind: string;
  data: unknown;
  ledger: number;
  txHash: string;
  ts: string;
}

export interface EventStore {
  list(q: EventQuery): Promise<StoredEvent[]>;
}

export interface AlertQuery {
  tripwire: string;
  limit: number;
  /** Alert id to page backwards from (exclusive), in (ledger, id) order. */
  before?: string;
}

export interface StoredAlert {
  id: string;
  monitorId: string;
  severity: string;
  eventId: string | null;
  ledger: number;
  data: unknown;
  createdAt: string;
}

export interface AlertReader {
  listAlerts(q: AlertQuery): Promise<StoredAlert[]>;
}

/** What the workers need: resume points, atomic event appends and idempotent alerts. */
export interface WorkerStore {
  cursor(id: string): Promise<{ value: string; ledger: number; updatedAt: Date } | null>;
  setCursor(id: string, value: string, ledger: number): Promise<unknown>;
  /** Returns the alerts that were new; ones already stored are skipped. */
  append(
    events: DecodedEvent[],
    cursorId: string,
    cursor: string,
    ledger: number,
    alerts?: AlertInput[],
  ): Promise<AlertInput[]>;
  /** Inserts alerts outside an event batch (state rules, backfill); returns the new ones. */
  recordAlerts(alerts: AlertInput[]): Promise<AlertInput[]>;
  /** Count of a tripwire's events of `kinds` with fromLedger < ledger <= toLedger. */
  countEvents(tripwire: string, kinds: string[], fromLedger: number, toLedger: number): Promise<number>;
  /** A tripwire's indexed events in chain order (for alert backfill). */
  eventsOf(tripwire: string, limit: number): Promise<DecodedEvent[]>;
}

const alertRow = (a: AlertInput) => ({
  id: a.id,
  tripwire: a.tripwire,
  monitorId: a.monitorId,
  severity: a.severity,
  eventId: a.eventId,
  ledger: a.ledger,
  data: { summary: a.summary, occurredAt: a.occurredAt.toISOString(), ...a.data } as object,
});

const created = (alerts: AlertInput[], ids: { id: string }[]) => {
  const fresh = new Set(ids.map((r) => r.id));
  return alerts.filter((a) => fresh.has(a.id));
};

export interface Database {
  ping(): Promise<boolean>;
}

