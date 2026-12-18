import { describe, expect, it } from 'vitest'
import type { Alert } from '@/lib/types'
import { alertSummary, alertTx, formatUtc } from '@/lib/alerts'

const alert = (data: Record<string, unknown>) =>
  ({ monitorId: 'Info.1.M.1', data }) as unknown as Alert

describe('alerts', () => {
  it('shortens account and contract ids so they fit a card', () => {
    const a = alert({
      summary:
        'fleet frozen: bounty claimed by GBJK3U6EVWA3ALF5DIVJ6UH5MSCLZCSAMGRELI3HGTFS7P54QQRUIBNP',
    })
    expect(alertSummary(a)).toBe('fleet frozen: bounty claimed by GBJK3U…IBNP')
  })
  it('formats ISO times the same on server and client', () => {
    expect(formatUtc('applies at 2026-12-22T20:20:12.000Z')).toBe(
      'applies at Dec 22, 20:20 UTC',
    )
  })
  it('falls back to the monitor id and reads only string tx hashes', () => {
    expect(alertSummary(alert({}))).toBe('Info.1.M.1')
    expect(alertTx(alert({ txHash: 7 }))).toBeUndefined()
  })
})
