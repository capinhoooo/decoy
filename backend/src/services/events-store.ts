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

