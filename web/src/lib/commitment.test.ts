import { describe, expect, it } from 'vitest'
import { randomSalt, validateCommitment } from '@/lib/commitment'

const ok = {
  hunter: 'GAQQQ4Z5AQXR6N7Q3WP52CZZAXHKM5VITOV3OJLPNH7F6GX3MSVI4O6Z',
  exploit: 'CAMZASSVTSNDU57IJ4COK4R57BU3TBXFNGMWZSGYYTVGTFYRSQ7P5SQG',
  salt: 'a'.repeat(64),
}

describe('validateCommitment', () => {
  // The first call loads the Stellar SDK, which is slow on a busy machine.
  it('accepts a real hunter, exploit and salt', async () => {
    expect(await validateCommitment(ok)).toEqual({})
  }, 30_000)
  it('rejects a bad checksum, an account as exploit and a short salt', async () => {
    const e = await validateCommitment({
      hunter: `${ok.hunter.slice(0, -1)}A`,
      exploit: ok.hunter,
      salt: 'abc',
    })
    expect(Object.keys(e).sort()).toEqual(['exploit', 'hunter', 'salt'])
  })
})

describe('randomSalt', () => {
  it('returns 64 hex characters and differs each call', () => {
    const a = randomSalt()
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(randomSalt()).not.toBe(a)
  })
})
