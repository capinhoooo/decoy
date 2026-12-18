import { describe, expect, it } from 'vitest'
import {
  formatAgo,
  formatUnits,
  ratioAtLeast,
  ratioDecimal,
} from '@/lib/amount'

describe('formatUnits', () => {
  it('formats the 100 XLM bounty from stroops', () => {
    expect(formatUnits('1000000000')).toBe('100')
  })
  it('groups thousands and trims trailing zeros', () => {
    expect(formatUnits('123456789012345')).toBe('12,345,678.9012')
    expect(formatUnits('15000000')).toBe('1.5')
  })
  it('keeps the sign and returns non-numbers unchanged', () => {
    expect(formatUnits('-25000000')).toBe('-2.5')
    expect(formatUnits('abc')).toBe('abc')
  })
})

describe('ratio helpers', () => {
  it('prints value per share with fixed digits', () => {
    expect(ratioDecimal('3', '2', 4)).toBe('1.5000')
    expect(ratioDecimal('1', '0')).toBe('n/a')
  })
  it('compares without floating point', () => {
    const health = { num: '10000000001', den: '10000000000' }
    const checkpoint = { num: '1', den: '1' }
    expect(ratioAtLeast(health, checkpoint)).toBe(true)
    expect(ratioAtLeast(checkpoint, health)).toBe(false)
  })
})

describe('formatAgo', () => {
  it('picks the largest whole unit', () => {
    const now = 1_000_000 * 1000
    expect(formatAgo(1_000_000 - 30, now)).toBe('30s ago')
    expect(formatAgo(1_000_000 - 7200, now)).toBe('2h ago')
    expect(formatAgo(1_000_000 + 50, now)).toBe('0s ago')
  })
})
