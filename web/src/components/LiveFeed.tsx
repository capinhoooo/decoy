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

export function LiveMonitors() {
  const { data, isPending } = useAlerts()
  return (
    <section aria-labelledby="monitors-title" className="mb-16">
      <SectionTitle>
        <span id="monitors-title">Live monitors</span>
      </SectionTitle>
      {isPending ? (
        <Skeleton className="h-40" />
      ) : data === null || data === undefined ? (
        <BackendNote what="Alerts" />
      ) : data.length === 0 ? (
        <Card>
          <p>No alerts yet.</p>
        </Card>
      ) : (
        <Card>
          <ul>
            {data.map((a) => {
              const tx = alertTx(a)
              return (
                <li
                  key={a.id}
                  className="flex flex-col gap-2 border-t border-abyss/10 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                  <span className="flex flex-wrap items-center gap-3">
                    <Pill tone={tone(a.severity)}>{a.severity}</Pill>
                    <span className="font-mono text-sm text-deep">
                      {a.monitorId}
                    </span>
                    <span className="text-abyss">{alertSummary(a)}</span>
                  </span>
                  <span className="flex items-baseline gap-4 text-sm">
                    <span className="text-deep/80">
                      ledger {a.ledger.toLocaleString('en-US')}
                    </span>
                    {tx && <TxLink hash={tx} />}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
      )}
    </section>
  )
}

export function RecentActivity() {
  const { data, isPending } = useEvents()
  return (
    <section aria-labelledby="activity-title" className="mb-24">
      <SectionTitle>
        <span id="activity-title">Recent on-chain activity</span>
      </SectionTitle>
      {isPending ? (
        <Skeleton className="h-40" />
      ) : data === null || data === undefined ? (
        <BackendNote what="Events" />
      ) : (
        <Card>
          <ul>
            {data.slice(0, 12).map((e) => (
              <li
                key={e.id}
                className="flex flex-col gap-1 border-t border-abyss/10 py-3 first:border-t-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
              >
                <span className="text-abyss">{describeEvent(e)}</span>
                <span className="flex items-baseline gap-4 text-sm">
                  <span className="text-deep/80">
                    ledger {e.ledger.toLocaleString('en-US')},{' '}
                    {e.ts.slice(0, 16).replace('T', ' ')} UTC
                  </span>
                  <TxLink hash={e.txHash} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  )
}
