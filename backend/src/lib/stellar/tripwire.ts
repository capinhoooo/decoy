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

/** Strict rise; the keeper skips pokes that would not move the checkpoint. */
export function grew(now: Health, ck: Health): boolean {
  if (now[1] === 0n) return false;
  if (ck[1] === 0n) return true;
  return now[0] * ck[1] > ck[0] * now[1];
}

const addr = (a: string) => new Address(a).toScVal();

/** Typed calls on one tripwire. Reads simulate; writes are signed by the keeper. */
export class Tripwire {
  constructor(
    private readonly soroban: Soroban,
    readonly id: string,
  ) {}

  private spec(): Promise<contract.Spec> {
    return this.soroban.spec(this.id);
  }

  private async read(method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const [spec, ret] = await Promise.all([this.spec(), this.soroban.simulate(this.id, method, args)]);
    return spec.funcResToNative(method, ret);
  }

  async status(): Promise<FleetStatus> {
    return decodeStatus(await this.read('status'));
  }

  async pending(): Promise<PendingPatch | null> {
    const p = (await this.read('pending')) as { hash: Uint8Array; version: string; eta: bigint } | null;
    if (!p) return null;
    return { hash: hex(p.hash), version: p.version, eta: Number(p.eta) };
  }

  async config(): Promise<TripwireConfig> {
    const c = (await this.read('config')) as {
      tag: string;
      frozen_hash: Uint8Array;
      bounty_token: string;
      bounty: bigint;
      patch_delay_secs: bigint;
      registry: string;
      registry_name: string;
    };
    return {
      tag: c.tag,
      frozenHash: hex(c.frozen_hash),
      bountyToken: c.bounty_token,
      bounty: c.bounty.toString(),
      patchDelaySecs: Number(c.patch_delay_secs),
      registry: c.registry,
      registryName: c.registry_name,
    };
  }

  async fleet(): Promise<string[]> {
    return (await this.read('fleet')) as string[];
  }

  async versions(): Promise<number[]> {
    return ((await this.read('versions')) as number[]).map(Number);
  }

  async identical(): Promise<boolean> {
    return Boolean(await this.read('identical'));
  }

  /** tag_hash() and the ledger it was read at (Repudiate.1.M.1 compares across ledgers). */
  async tagHashAt(): Promise<{ hash: string | null; ledger: number }> {
    const [spec, r] = await Promise.all([this.spec(), this.soroban.simulateAt(this.id, 'tag_hash')]);
    const h = spec.funcResToNative('tag_hash', r.retval);
    return { hash: h ? hex(h) : null, ledger: r.latestLedger };
  }

  async tagHash(): Promise<string | null> {
    const h = await this.read('tag_hash');
    return h ? hex(h) : null;
  }

  /** OpenZeppelin Ownable owner; null once ownership is renounced. */
  async owner(): Promise<string | null> {
    const o = await this.read('get_owner');
    return o === null || o === undefined ? null : String(o);
  }

  /** Plain-Wasm instance of the frozen build; bump() keeps its code alive. */
  async sentinel(): Promise<string> {
    return String(await this.read('sentinel'));
  }

  async checkpoint(pool: string): Promise<Health> {
    return decodeHealth(await this.read('checkpoint', [addr(pool)]));
  }

  async isBreached(pool: string): Promise<boolean> {
    return Boolean(await this.read('is_breached', [addr(pool)]));
  }

  async commitmentOf(hunter: string, exploit: string, saltHex: string): Promise<string> {
    const salt = xdr.ScVal.scvBytes(Buffer.from(saltHex, 'hex'));
    return hex(await this.read('commitment_of', [addr(hunter), addr(exploit), salt]));
  }

  async committedAt(commitmentHex: string): Promise<number | null> {
    const v = await this.read('committed_at', [xdr.ScVal.scvBytes(Buffer.from(commitmentHex, 'hex'))]);
    return v === null || v === undefined ? null : Number(v);
  }

  poke(signer: TxSigner, pool: string): Promise<Submitted> {
    return this.soroban.submit(signer, this.id, 'poke', [addr(pool)]);
  }

  tripBreach(signer: TxSigner, pool: string): Promise<Submitted> {
    return this.soroban.submit(signer, this.id, 'trip_breach', [addr(pool)]);
  }

  bump(signer: TxSigner): Promise<Submitted> {
    return this.soroban.submit(signer, this.id, 'bump', []);
  }
}

// Pools share one interface across the v1, v2 and frozen builds.
const poolRead = async (soroban: Soroban, pool: string, method: string) =>
  scValToNative(await soroban.simulate(pool, method, [], POOL_ERRORS));

export async function poolState(soroban: Soroban, pool: string): Promise<Snap> {
  return decodeSnap(await poolRead(soroban, pool, 'state'));
}

export async function poolHealth(soroban: Soroban, pool: string): Promise<Health> {
  return decodeHealth(await poolRead(soroban, pool, 'decoy_health'));
}

/** OpenZeppelin Pausable read: true once the tag points at the frozen build. */
export async function poolPaused(soroban: Soroban, pool: string): Promise<boolean> {
  return Boolean(await poolRead(soroban, pool, 'paused'));
}
