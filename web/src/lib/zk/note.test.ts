import { describe, expect, it } from 'vitest'
import { BN254_FR, isCanonicalField, isNote, randomField } from '@/lib/zk/note'

describe('note fields', () => {
  it('draws 31 random bytes behind a zero byte, always below the modulus', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 500; i++) {
      const f = randomField()
      expect(f).toMatch(/^00[0-9a-f]{62}$/)
      expect(BigInt(`0x${f}`) < BN254_FR).toBe(true)
      expect(isCanonicalField(f)).toBe(true)
      seen.add(f)
    }
    expect(seen.size).toBe(500)
  })

  it('rejects values at or above the modulus', () => {
    expect(isCanonicalField(BN254_FR.toString(16).padStart(64, '0'))).toBe(
      false,
    )
    expect(isCanonicalField('ff'.repeat(32))).toBe(false)
    expect(
      isCanonicalField((BN254_FR - 1n).toString(16).padStart(64, '0')),
    ).toBe(true)
  })

  it('recognises a note file', () => {
    const h = 'a'.repeat(64)
    expect(isNote({ nullifier: h, secret: h, wasmHash: h, leaf: h })).toBe(true)
    expect(isNote({ nullifier: h })).toBe(false)
    expect(isNote(null)).toBe(false)
  })
})
