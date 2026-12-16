import { Address, contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import { POOL_ERRORS } from './errors.ts';
import type { Soroban, Submitted, TxSigner } from './soroban.ts';

/** (reserve_a, reserve_b, total_shares) as returned by pool `state()`. */
export type Snap = [bigint, bigint, bigint];

/**
 * (num, den) from pool `decoy_health()` and tripwire `checkpoint()`: value per
 * share is num/den. For the demo AMM it is (ra*rb, S^2).
 */
export type Health = [bigint, bigint];

export type FleetStatus =
  | { state: 'armed' }
  | { state: 'frozen'; reason: 'claimed' | 'breach'; by: string; ledger: number };

export interface TripwireConfig {
  tag: string;
  frozenHash: string;
  bountyToken: string;
  bounty: string;
  patchDelaySecs: number;
  registry: string;
  registryName: string;
}

export interface PendingPatch {
  hash: string;
  version: string;
  eta: number;
}

type Tagged = { tag: string; values?: unknown[] };

const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString('hex');

export function decodeStatus(v: unknown): FleetStatus {
  const s = v as Tagged;
  if (s.tag === 'Armed') return { state: 'armed' };
  if (s.tag === 'Frozen' && s.values) {
    const [reason, ledger] = s.values as [Tagged, number];
    const by = String(reason.values?.[0] ?? '');
    return {
      state: 'frozen',
      reason: reason.tag === 'Claimed' ? 'claimed' : 'breach',
      by,
      ledger: Number(ledger),
    };
  }
  throw new Error(`unexpected status shape: ${JSON.stringify(s)}`);
}

export function decodeSnap(v: unknown): Snap {
  const t = v as unknown[];
  if (!Array.isArray(t) || t.length !== 3) throw new Error('expected an (i128, i128, i128) tuple');
  return [BigInt(t[0] as bigint), BigInt(t[1] as bigint), BigInt(t[2] as bigint)];
}

export function decodeHealth(v: unknown): Health {
  const t = v as unknown[];
  if (!Array.isArray(t) || t.length !== 2) throw new Error('expected a (U256, U256) tuple');
  return [BigInt(t[0] as bigint), BigInt(t[1] as bigint)];
}

/**
 * Mirrors pool_core::fell: value per share dropped below the checkpoint, compared
 * by cross-multiplying. An empty pool or empty checkpoint never breaches.
 */
export function fell(now: Health, ck: Health): boolean {
  if (now[1] === 0n || ck[1] === 0n) return false;
  return now[0] * ck[1] < ck[0] * now[1];
}

