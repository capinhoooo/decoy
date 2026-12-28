import { StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { DecodedEvent, RawEvent } from './events.ts';

/** The claimer's #[contractevent] structs (zk/anon_claim_contract/src/lib.rs), by prefix topic. */
export type ZkEventKind = 'committed' | 'announced' | 'anon_claimed';

export interface CommittedData {
  leaf: string;
  index: number;
  root: string;
}

export interface AnnouncedData {
  wasm_hash: string;
  exploit: string;
  ledger: number;
}

export interface AnonClaimedData {
  nullifier_hash: string;
  recipient: string;
  wasm_hash: string;
}

type FieldType = 'bytes32' | 'u32' | 'contract' | 'account_or_contract';

const FIELDS: Record<ZkEventKind, Record<string, FieldType>> = {
  committed: { leaf: 'bytes32', index: 'u32', root: 'bytes32' },
  announced: { wasm_hash: 'bytes32', exploit: 'contract', ledger: 'u32' },
  anon_claimed: { nullifier_hash: 'bytes32', recipient: 'account_or_contract', wasm_hash: 'bytes32' },
};

export const HEX32 = /^[0-9a-f]{64}$/;

/** A claimer event that does not match the contract's schema. Never stored. */
export class ZkEventError extends Error {
  constructor(
    readonly eventId: string,
    detail: string,
  ) {
    super(`zk event ${eventId}: ${detail}`);
    this.name = 'ZkEventError';
  }
}

/** ChainEvent.tripwire key for a claimer's events; not a strkey, so no fleet query can match it. */
export const zkEventsKey = (claimerId: string) => `zk:${claimerId}`;

function field(id: string, name: string, type: FieldType, v: xdr.ScVal): string | number {
  const fail = (why: string): never => {
    throw new ZkEventError(id, `${name} ${why}`);
  };
  switch (type) {
    case 'bytes32': {
      if (v.type !== 'scvBytes') return fail(`must be BytesN<32>, got ${v.type}`);
      const hex = Buffer.from(scValToNative(v) as Uint8Array).toString('hex');
      return HEX32.test(hex) ? hex : fail('must be 32 bytes');
    }
    case 'u32': {
      if (v.type !== 'scvU32') return fail(`must be u32, got ${v.type}`);
      const n = scValToNative(v) as number;
      return Number.isInteger(n) && n >= 0 && n <= 0xffff_ffff ? n : fail('out of u32 range');
    }
    case 'contract':
    case 'account_or_contract': {
      if (v.type !== 'scvAddress') return fail(`must be an Address, got ${v.type}`);
      const a = String(scValToNative(v));
      if (StrKey.isValidContract(a)) return a;
      if (type === 'account_or_contract' && StrKey.isValidEd25519PublicKey(a)) return a;
      return fail(`is not a valid ${type === 'contract' ? 'C...' : 'G... or C...'} address`);
    }
  }
}

/**
 * Decodes one claimer event strictly: a single symbol topic naming a known struct and a
 * map value with exactly that struct's fields and types. Anything else throws, so a
 * malformed or foreign event is never stored or served.
 */
export function decodeZkEvent(ev: RawEvent, claimerId: string): DecodedEvent {
  if (ev.contractId !== claimerId) throw new ZkEventError(ev.id, `emitted by ${ev.contractId}, not the claimer`);
  const [topic, ...rest] = ev.topic;
  if (!topic || topic.type !== 'scvSymbol' || rest.length) {
    throw new ZkEventError(ev.id, 'expected exactly one symbol topic');
  }
  const kind = topic.sym.toString();
  if (!Object.hasOwn(FIELDS, kind)) throw new ZkEventError(ev.id, `unknown kind ${kind}`);
  const schema = FIELDS[kind as ZkEventKind];
  if (ev.value.type !== 'scvMap' || !ev.value.map) throw new ZkEventError(ev.id, 'value must be a map');

  const data: Record<string, string | number> = {};
  for (const entry of ev.value.map) {
    const k = entry.key;
    if (k.type !== 'scvSymbol') throw new ZkEventError(ev.id, 'map keys must be symbols');
    const name = k.sym.toString();
    const type = Object.hasOwn(schema, name) ? schema[name] : undefined;
    if (!type) throw new ZkEventError(ev.id, `unexpected field ${name}`);
    if (Object.hasOwn(data, name)) throw new ZkEventError(ev.id, `duplicate field ${name}`);
    data[name] = field(ev.id, name, type, entry.val);
  }
  for (const name of Object.keys(schema)) {
    if (!Object.hasOwn(data, name)) throw new ZkEventError(ev.id, `missing field ${name}`);
  }

  const ts = new Date(ev.ledgerClosedAt);
  if (Number.isNaN(ts.getTime())) throw new ZkEventError(ev.id, 'invalid ledgerClosedAt');
  if (!HEX32.test(ev.txHash)) throw new ZkEventError(ev.id, 'invalid txHash');
  // Ids are stored as keys and sorted as strings, so the RPC's zero padded shape is required.
  if (!/^[0-9]{19}-[0-9]{10}$/.test(ev.id)) throw new ZkEventError(ev.id, 'invalid event id');
  if (!Number.isInteger(ev.ledger) || ev.ledger <= 0) throw new ZkEventError(ev.id, 'invalid ledger');
  return {
    id: ev.id,
    tripwire: zkEventsKey(claimerId),
    contract: ev.contractId,
    kind,
    data,
    ledger: ev.ledger,
    txHash: ev.txHash,
    ts,
  };
}
