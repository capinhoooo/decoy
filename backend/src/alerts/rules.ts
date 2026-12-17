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

/**
 * Event rules for the on-chain monitors. Pure: `now` only feeds the time left to a
 * patch's eta. Events from other contracts (pools) never alert.
 */
export function alertsForEvents(events: DecodedEvent[], now: number): AlertInput[] {
  const out: AlertInput[] = [];
  for (const e of events) {
    if (e.contract !== e.tripwire) continue;
    const d = e.data;
    switch (e.kind) {
      case 'patch_proposed': {
        const eta = Number(d.eta);
        const secondsToEta = Number.isFinite(eta) ? eta - Math.floor(now / 1000) : null;
        out.push(
          eventAlert(e, 'Tamper.1.M.1', 'high', `patch ${String(d.version)} queued, applies at ${new Date(eta * 1000).toISOString()}`, {
            hash: d.hash,
            version: d.version,
            eta,
            etaIso: Number.isFinite(eta) ? new Date(eta * 1000).toISOString() : null,
            secondsToEta,
            etaPassed: secondsToEta !== null && secondsToEta <= 0,
          }),
        );
        break;
      }
      case 'patch_applied':
        out.push(eventAlert(e, 'Tamper.1.M.2', 'info', `patch ${String(d.version)} applied`, { hash: d.hash, version: d.version }));
        break;
      case 'ownership_transfer': {
        // OpenZeppelin Ownable: live_until_ledger 0 cancels a pending transfer.
        const cancel = Number(d.live_until_ledger) === 0;
        out.push(
          eventAlert(
            e,
            'Elevation.1.M.1',
            'critical',
            cancel ? 'ownership transfer cancelled' : `ownership transfer to ${String(d.new_owner)} proposed`,
            { oldOwner: d.old_owner, newOwner: d.new_owner, liveUntilLedger: d.live_until_ledger, cancel },
          ),
        );
        break;
      }
      case 'ownership_transfer_completed':
        out.push(
          eventAlert(e, 'Elevation.1.M.1', 'critical', `ownership transferred to ${String(d.new_owner)}`, {
            newOwner: d.new_owner,
          }),
        );
        break;
      case 'fleet_frozen': {
        const r = (d.reason ?? {}) as Reason;
        const who = String(r.values?.[0] ?? '');
        const claimed = r.tag === 'Claimed';
        out.push(
          eventAlert(
            e,
            claimed ? 'Info.1.M.1' : 'Tamper.3.M.3',
            'critical',
            claimed ? `fleet frozen: bounty claimed by ${who}` : `fleet frozen: breach of pool ${who}`,
            { reason: claimed ? 'claimed' : 'breach', by: who, frozenHash: d.frozen_hash },
          ),
        );
        break;
      }
      case 'decoy_rotated':
        out.push(eventAlert(e, 'Info.1.M.2', 'info', `decoy rotated to ${String(d.new)}`, { old: d.old, new: d.new }));
        break;
    }
  }
  return out;
}

export interface TagRead {
  hash: string | null;
  ledger: number;
}

/**
 * Repudiate.1.M.1: a tag repoint emits no system event, so a hash change is
 * explained only by tripwire's own fleet_frozen or patch_applied in between.
 */
export function tagChangeAlert(
  tripwire: string,
  prev: TagRead,
  now: TagRead,
  explainingEvents: number,
  occurredAt: Date,
): AlertInput | null {
  if (prev.hash === now.hash || explainingEvents > 0) return null;
  return {
    id: `${tripwire}:Repudiate.1.M.1:${now.ledger}:${now.hash ?? 'none'}`,
    tripwire,
    monitorId: 'Repudiate.1.M.1',
    severity: 'critical',
    eventId: null,
    ledger: now.ledger,
    occurredAt,
    summary: `tag hash changed without fleet_frozen or patch_applied between ledgers ${prev.ledger} and ${now.ledger}`,
    data: { previousHash: prev.hash, currentHash: now.hash, fromLedger: prev.ledger, toLedger: now.ledger },
  };
}

/**
 * DoS.2.M.1: some tracked entry has under a day of TTL. Keyed by the lowest
 * liveUntilLedgerSeq, so one low-TTL episode alerts once, and again only after
 * a bump moves it and it runs low again.
 */
export function ttlAlert(
  tripwire: string,
  report: { latestLedger: number; minLedgersLeft: number | null },
  occurredAt: Date,
): AlertInput | null {
  const left = report.minLedgersLeft;
  if (left === null || left >= TTL_ALERT_LEDGERS) return null;
  const minLiveUntil = report.latestLedger + left;
  return {
    id: `${tripwire}:DoS.2.M.1:${minLiveUntil}`,
    tripwire,
    monitorId: 'DoS.2.M.1',
    severity: 'high',
    eventId: null,
    ledger: report.latestLedger,
    occurredAt,
    summary: `an entry expires in ${left} ledgers (under 1 day)`,
    data: { minLedgersLeft: left, minLiveUntilLedgerSeq: minLiveUntil },
  };
}
