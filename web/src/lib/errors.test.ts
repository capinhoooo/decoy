import { describe, expect, it } from 'vitest'
import { decodeError, localErrorMap } from '@/lib/errors'

describe('decodeError', () => {
  it('names tripwire codes and adds the fix', () => {
    const d = decodeError('HostError: Error(Contract, #4)', localErrorMap)
    expect(d.code).toBe(4)
    expect(d.message).toMatch(/^#4 NotBreached\. /)
  })
  it('reads 1000 and up from the pool table', () => {
    const d = decodeError('Error(Contract, #1000)', localErrorMap)
    expect(d.name).toBe('EnforcedPause')
  })
  it('explains auth failures and trims unknown errors', () => {
    expect(decodeError('Error(Auth, InvalidAction)', localErrorMap).name).toBe(
      'Auth',
    )
    const long = 'x '.repeat(400)
    expect(decodeError(long, localErrorMap).message.length).toBeLessThanOrEqual(
      240,
    )
  })
})
