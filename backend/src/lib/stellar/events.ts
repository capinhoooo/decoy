import { contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import { toJsonSafe } from '../json.ts';

/** The fields of an RPC getEvents entry the cache needs, with the emitter as a strkey. */
export interface RawEvent {
  id: string;
  contractId: string;
  topic: xdr.ScVal[];
  value: xdr.ScVal;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
}

export interface DecodedEvent {
  id: string;
  tripwire: string;
  contract: string;
  kind: string;
  data: Record<string, unknown>;
  ledger: number;
  txHash: string;
  ts: Date;
}

const native = (v: xdr.ScVal): unknown => {
  try {
    return toJsonSafe(scValToNative(v));
  } catch {
    return v.toXDR('base64');
  }
};

/**
 * `kind` is the event's prefix topic (sdk 30 #[contractevent] uses the snake
 * case struct name, e.g. fleet_frozen). Tripwire events are decoded with the
 * contract's own spec; anything else keeps its topics and value as plain JSON.
 */
export function decodeEvent(
  ev: RawEvent,
  tripwireId: string,
  spec: contract.Spec | null,
): DecodedEvent {
  const first = ev.topic[0];
  const kind = first && first.type === 'scvSymbol' ? first.sym.toString() : 'unknown';
  let data: Record<string, unknown> | null = null;
  if (spec && ev.contractId === tripwireId) {
    try {
      const parsed = spec.parseEvent(ev.topic, ev.value);
      if (parsed) data = { event: parsed.name, ...(toJsonSafe(parsed.data) as object) };
    } catch {
      data = null;
    }
  }
  data ??= { topics: ev.topic.map(native), value: native(ev.value) };
  return {
    id: ev.id,
    tripwire: tripwireId,
    contract: ev.contractId,
    kind,
    data,
    ledger: ev.ledger,
    txHash: ev.txHash,
    ts: new Date(ev.ledgerClosedAt),
  };
}

/** Converts an RPC response entry (raw base64 or parsed) into RawEvent. */
export function rawEventFrom(e: {
  id: string;
  contractId?: string | { contractId(): string };
  topic?: (string | xdr.ScVal)[];
  value: string | xdr.ScVal;
  ledger: number;
  ledgerClosedAt: string;
  txHash: string;
}): RawEvent {
  const sc = (v: string | xdr.ScVal) => (typeof v === 'string' ? xdr.ScVal.fromXDR(v, 'base64') : v);
  const cid = e.contractId;
  return {
    id: e.id,
    contractId: typeof cid === 'string' ? cid : (cid?.contractId() ?? ''),
    topic: (e.topic ?? []).map(sc),
    value: sc(e.value),
    ledger: e.ledger,
    ledgerClosedAt: e.ledgerClosedAt,
    txHash: e.txHash,
  };
}
