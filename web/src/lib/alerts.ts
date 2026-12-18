import type { Alert } from '@/lib/types'

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]
const ISO = /(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):\d{2}(?:\.\d+)?Z/g

/** "2026-12-22T20:20:12.000Z" becomes "Dec 22, 20:20 UTC". Fixed format, so server and client agree. */
export const formatUtc = (text: string) =>
  text.replace(
    ISO,
    (_, _y: string, mo: string, d: string, h: string, mi: string) =>
      `${MONTHS[Number(mo) - 1] ?? mo} ${Number(d)}, ${h}:${mi} UTC`,
  )

// Account and contract strkeys are 56 characters and would overflow any card.
const STRKEY = /\b[GC][A-Z2-7]{55}\b/g

export const alertSummary = (a: Alert) =>
  formatUtc(str(a.data.summary) ?? a.monitorId).replace(
    STRKEY,
    (k) => `${k.slice(0, 6)}…${k.slice(-4)}`,
  )
export const alertTx = (a: Alert) => str(a.data.txHash)
