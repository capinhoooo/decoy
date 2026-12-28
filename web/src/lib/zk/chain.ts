// Claimer reads from the browser: simulated view calls through the shared RPC helper.
import { xdr } from '@stellar/stellar-sdk'
import { read } from '@/lib/rpc'
import { fromHexBytes, toHex } from '@/lib/zk/bytes'

const bytes = (hex: string) => xdr.ScVal.scvBytes(fromHexBytes(hex) as Buffer)

const opt = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v)

export async function claimerState(claimer: string, wasmHash: string) {
  const [next, latest, announced] = await Promise.all([
    read(claimer, 'next_index'),
    read(claimer, 'latest_root'),
    read(claimer, 'announced_at', [bytes(wasmHash)]),
  ])
  return {
    nextIndex: Number(next),
    latestRoot: latest ? toHex(latest as Uint8Array) : null,
    announcedAt: opt(announced),
  }
}

export async function rootLedger(claimer: string, root: string) {
  return opt(await read(claimer, 'root_ledger', [bytes(root)]))
}

export async function isSpent(claimer: string, nullifierHash: string) {
  return Boolean(await read(claimer, 'is_spent', [bytes(nullifierHash)]))
}
