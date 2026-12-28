import { toHex } from '@/lib/zk/bytes'

export const BN254_FR =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n

/** 31 random bytes behind a zero byte: below the BN254 modulus, like `randomField` in the CLI. */
export function randomField(): string {
  const b = new Uint8Array(32)
  crypto.getRandomValues(b.subarray(1))
  return toHex(b)
}

export const isCanonicalField = (hex: string) =>
  /^[0-9a-f]{64}$/.test(hex) && BigInt(`0x${hex}`) < BN254_FR

export interface Note {
  nullifier: string
  secret: string
  wasmHash: string
  leaf: string
}

/** The downloadable note: the same keys as the CLI's .decoy-zk-note.json. */
export const noteFile = (n: Note) => JSON.stringify(n, null, 2) + '\n'

export const isNote = (v: unknown): v is Note =>
  typeof v === 'object' &&
  v !== null &&
  (['nullifier', 'secret', 'wasmHash', 'leaf'] as const).every((k) => {
    const x = (v as Record<string, unknown>)[k]
    return typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
  })
