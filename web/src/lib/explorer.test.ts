import { describe, expect, it } from 'vitest'
import {
  addressUrl,
  isContractId,
  isHash,
  shorten,
  txUrl,
} from '@/lib/explorer'

const TRIPWIRE = 'CB4NGLTP4TVJXNQDXFIWZT2BF4IAOFB4CPUNI2ZW2P64BUGBPYJTPOF6'
const HUNTER = 'GAQQQ4Z5AQXR6N7Q3WP52CZZAXHKM5VITOV3OJLPNH7F6GX3MSVI4O6Z'
const TX = '9658070b36ac62f6ef5eb763f581aece5628a423924a7317a31ba8906609fa86'

describe('explorer links', () => {
  it('links only well-formed contracts, accounts and hashes', () => {
    expect(addressUrl(TRIPWIRE)).toMatch(/\/contract\/CB4NGL/)
    expect(addressUrl(HUNTER)).toMatch(/\/account\/GAQQQ4/)
    expect(txUrl(TX)).toMatch(/\/tx\/9658070b/)
    expect(addressUrl('javascript:alert(1)')).toBeNull()
    expect(txUrl(`${TX}"><script>`)).toBeNull()
  })
  it('classifies ids', () => {
    expect(isContractId(TRIPWIRE)).toBe(true)
    expect(isContractId(HUNTER)).toBe(false)
    expect(isHash(TX)).toBe(true)
  })
  it('shortens long values and leaves short ones', () => {
    expect(shorten(TRIPWIRE)).toBe('CB4NGL…JTPOF6')
    expect(shorten('abc')).toBe('abc')
  })
})
