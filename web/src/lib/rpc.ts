// Browser-side read-only fallback. Mirrors the backend's reads with null-source simulations.
// The browser needs the npm polyfill, not the node: builtin.
// eslint-disable-next-line node/prefer-node-protocol
import { Buffer } from 'buffer'
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  StrKey,
  TransactionBuilder,
  contract,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import type {
  CommitmentView,
  Executable,
  FleetStatus,
  FleetView,
  PendingPatch,
  PoolView,
  Ratio,
  Sourced,
  StatusView,
  TripwireConfig,
  TtlReport,
} from '@/lib/types'
import { env } from '@/env'
import { staticProofs } from '@/lib/proofs'

// The SDK expects a global Buffer in browsers.
const g = globalThis as { Buffer?: typeof Buffer }
g.Buffer ??= Buffer

export const server = new rpc.Server(env.VITE_RPC_URL)
export const tripwireId = staticProofs.contracts.tripwire
export const hex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

let inflight = 0
const waiting: Array<() => void> = []
// Public RPC rejects bursts, so keep a few simulations in flight at a time.
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= 4) await new Promise<void>((r) => waiting.push(r))
  inflight++
  try {
    return await fn()
  } finally {
    inflight--
    waiting.shift()?.()
  }
}

