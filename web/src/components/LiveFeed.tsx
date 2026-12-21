import type { ChainEvent } from '@/lib/types'
import { TxLink } from '@/components/ui/AddressLink'
import { Card, Pill, SectionTitle } from '@/components/ui/Card'
import { Skeleton } from '@/components/ui/Status'
import { useAlerts, useEvents } from '@/hooks/queries'
import { alertSummary, alertTx } from '@/lib/alerts'
import { shorten } from '@/lib/explorer'

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

function describeEvent(e: ChainEvent): string {
  const d = e.data
  switch (e.kind) {
    case 'claimed':
      return `Claimed by ${shorten(str(d.hunter) ?? '')}`
    case 'fleet_frozen': {
      const reason = d.reason as { tag?: string } | undefined
      return `Fleet frozen (${reason?.tag === 'Claimed' ? 'claim' : 'breach'})`
    }
    case 'committed':
      return `Commit ${shorten(str(d.commitment) ?? '', 8, 6)}`
    case 'patch_proposed':
      return `Patch ${str(d.version) ?? ''} proposed`
    case 'patch_applied':
      return `Patch ${str(d.version) ?? ''} applied`
    case 'decoy_rotated':
      return `Decoy rotated to ${shorten(str(d.new) ?? '')}`
    default:
      return e.kind.replaceAll('_', ' ')
  }
}

const tone = (s: string) =>
  s === 'critical' || s === 'high' ? 'abyss' : s === 'info' ? 'sky' : 'white'

function BackendNote({ what }: { what: string }) {
  return (
    <Card>
      <p>
        {what} need the backend. It is not reachable right now, so this feed is
        hidden.
      </p>
    </Card>
  )
}

