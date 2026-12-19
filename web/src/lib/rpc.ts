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

async function read(
  id: string,
  method: string,
  args: Array<xdr.ScVal> = [],
): Promise<unknown> {
  return slot(async () => {
    const tx = new TransactionBuilder(new Account(contract.NULL_ACCOUNT, '0'), {
      fee: BASE_FEE,
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(id).call(method, ...args))
      .setTimeout(60)
      .build()
    const sim = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(sim))
      throw new Error(`${method}: ${sim.error}`)
    if (!sim.result) throw new Error(`${method}: empty result`)
    return scValToNative(sim.result.retval)
  })
}

export const addr = (a: string) => new Address(a).toScVal()

function decodeStatus(v: unknown): FleetStatus {
  const [tag, reason, ledger] = v as [string, [string, string?]?, number?]
  if (tag === 'Armed') return { state: 'armed' }
  if (tag === 'Frozen' && reason) {
    return {
      state: 'frozen',
      reason: reason[0] === 'Claimed' ? 'claimed' : 'breach',
      by: String(reason[1] ?? ''),
      ledger: Number(ledger),
    }
  }
  throw new Error('unexpected status shape')
}

async function readConfig(): Promise<TripwireConfig> {
  const c = (await read(tripwireId, 'config')) as {
    tag: string
    frozen_hash: Uint8Array
    bounty_token: string
    bounty: bigint
    patch_delay_secs: bigint
    registry: string
    registry_name: string
  }
  return {
    tag: c.tag,
    frozenHash: hex(c.frozen_hash),
    bountyToken: c.bounty_token,
    bounty: c.bounty.toString(),
    patchDelaySecs: Number(c.patch_delay_secs),
    registry: c.registry,
    registryName: c.registry_name,
  }
}

