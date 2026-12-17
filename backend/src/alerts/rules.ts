import type { DecodedEvent } from '../lib/stellar/events.ts';

export type Severity = 'info' | 'high' | 'critical';

/** An alert before persistence. `id` is derived from its cause, which makes inserts idempotent. */
export interface AlertInput {
  id: string;
  tripwire: string;
  monitorId: string;
  severity: Severity;
  eventId: string | null;
  ledger: number;
  /** When the cause happened on chain; webhooks skip causes older than the age window. */
  occurredAt: Date;
  summary: string;
  data: Record<string, unknown>;
}

/** The contract extends TTLs only when under 1 day remains; below it the fleet is at risk. */
export const TTL_ALERT_LEDGERS = 17_280;

const eventAlert = (
  e: DecodedEvent,
  monitorId: string,
  severity: Severity,
  summary: string,
  extra: Record<string, unknown> = {},
): AlertInput => ({
  id: `${e.tripwire}:${monitorId}:${e.id}`,
  tripwire: e.tripwire,
  monitorId,
  severity,
  eventId: e.id,
  ledger: e.ledger,
  occurredAt: e.ts,
  summary,
  data: { kind: e.kind, txHash: e.txHash, event: e.data, ...extra },
});

type Reason = { tag?: string; values?: unknown[] };

