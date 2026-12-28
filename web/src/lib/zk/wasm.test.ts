import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MAX_WASM_BYTES,
  freshBuild,
  isWasm,
  wasmHashOf,
  withCustomSection,
} from '@/lib/zk/wasm'
import { REFERENCE_EXPLOIT_SHA256 } from '@/lib/zk/assets'

const reference = new Uint8Array(
  readFileSync('public/zk/reference-exploit.wasm'),
)

describe('custom section', () => {
  it('ships the reference exploit with its recorded hash', async () => {
    expect(await wasmHashOf(reference)).toBe(REFERENCE_EXPLOIT_SHA256)
  })

  it('appends id 0, a LEB128 size, the name and the payload', () => {
    const out = withCustomSection(reference, 'decoy', new Uint8Array([1, 2, 3]))
    const tail = out.subarray(reference.length)
    expect(Array.from(tail)).toEqual([
      0,
      9,
      5,
      ...new TextEncoder().encode('decoy'),
      1,
      2,
      3,
    ])
  })

  it('uses a multi byte LEB128 size for a long payload', () => {
    const out = withCustomSection(reference, 'x', new Uint8Array(200))
    // body = 1 (name length) + 1 (name) + 200 = 202 = 0xca 0x01
    expect(
      Array.from(out.subarray(reference.length, reference.length + 3)),
    ).toEqual([0, 0xca, 0x01])
  })

  it('keeps the magic and version, and the original bytes untouched', () => {
    const out = freshBuild(reference)
    expect(isWasm(out)).toBe(true)
    expect(Array.from(out.subarray(0, 8))).toEqual([
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ])
    expect(Array.from(out.subarray(0, reference.length))).toEqual(
      Array.from(reference),
    )
  })

  it('changes the hash on every build and stays a valid module', async () => {
    const a = freshBuild(reference)
    const b = freshBuild(reference)
    expect(await wasmHashOf(a)).not.toBe(await wasmHashOf(b))
    expect(await wasmHashOf(a)).not.toBe(REFERENCE_EXPLOIT_SHA256)
    expect(a.length).toBeLessThan(MAX_WASM_BYTES)
    // The engine accepts the extra section.
    expect(WebAssembly.validate(a as BufferSource)).toBe(true)
  })

  it('refuses bytes that are not Wasm', () => {
    expect(() =>
      withCustomSection(new Uint8Array([1, 2, 3]), 'x', new Uint8Array(1)),
    ).toThrow()
    expect(isWasm(new Uint8Array())).toBe(false)
  })
})
