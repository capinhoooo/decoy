import { sha256Hex } from '@/lib/zk/bytes'

/** The relayer accepts at most 64 KiB of Wasm. */
export const MAX_WASM_BYTES = 64 * 1024

const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]

export const isWasm = (b: Uint8Array) =>
  b.length >= HEADER.length && HEADER.every((x, i) => b[i] === x)

function leb128(n: number): Array<number> {
  const out: Array<number> = []
  do {
    let byte = n & 0x7f
    n >>>= 7
    if (n !== 0) byte |= 0x80
    out.push(byte)
  } while (n !== 0)
  return out
}

/** Appends a custom section (id 0): size, name length, name, payload. Engines skip it. */
export function withCustomSection(
  wasm: Uint8Array,
  name: string,
  payload: Uint8Array,
): Uint8Array {
  if (!isWasm(wasm)) throw new Error('not a WebAssembly module')
  const nameBytes = new TextEncoder().encode(name)
  const body = [...leb128(nameBytes.length), ...nameBytes, ...payload]
  const out = new Uint8Array(
    wasm.length + 1 + leb128(body.length).length + body.length,
  )
  out.set(wasm)
  out.set([0, ...leb128(body.length), ...body], wasm.length)
  return out
}

/** The reference exploit plus 16 random bytes, so its hash has never been on chain. */
export function freshBuild(reference: Uint8Array): Uint8Array {
  return withCustomSection(
    reference,
    'decoy',
    crypto.getRandomValues(new Uint8Array(16)),
  )
}

export const wasmHashOf = (wasm: Uint8Array) => sha256Hex(wasm)
