import { describe, expect, it } from 'vitest'
import { formatStroops } from '@/lib/zk/browser'

describe('formatStroops', () => {
  it('formats stroops as XLM with 7 decimals', () => {
    expect(formatStroops(1_000_000_000n)).toBe('100.0000000')
    expect(formatStroops(1n)).toBe('0.0000001')
    expect(formatStroops(0n)).toBe('0.0000000')
  })
})
