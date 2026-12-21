import { createFileRoute } from '@tanstack/react-router'
import type { PoolView, StatusView } from '@/lib/types'
import AirCard from '@/components/cards/AirCard'
import { FleetPoolScene } from '@/components/cards/pages'
import KeeperPanel from '@/components/actions/KeeperPanel'
import { Card, PageShell, Pill } from '@/components/ui/Card'
import {
  ExploreHeader,
  IconDisc,
  Section,
  row,
  tableShell,
  td,
  th,
} from '@/components/ui/Explore'
import { cnm } from '@/utils/style'
import { AddressLink, Hash } from '@/components/ui/AddressLink'
import { Kv } from '@/components/ui/Code'
import {
  QueryError,
  Skeleton,
  SourceChip,
  StatusBadge,
} from '@/components/ui/Status'
import { useFleet, useStatus } from '@/hooks/queries'
import { useNow } from '@/hooks/useNow'
import { formatUnits, ratioAtLeast, ratioDecimal } from '@/lib/amount'

export const Route = createFileRoute('/fleet')({
  head: () => ({ meta: [{ title: 'Fleet | Decoy' }] }),
  component: FleetPage,
})

const versionLabel = (v: number | null) =>
  v === null
    ? 'unknown'
    : v === 1
      ? '1 (live)'
      : v === 2
        ? '2 (patched)'
        : v === 99
          ? '99 (frozen)'
          : String(v)

function Countdown({ eta }: { eta: number }) {
  const now = useNow()
  if (now === null) return <span>...</span>
  const s = Math.floor(eta - now / 1000)
  if (s <= 0) return <span>ready to apply</span>
  return (
    <span>{`${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`}</span>
  )
}

function TripwireCard({ status }: { status: StatusView }) {
  const s = status.status
  return (
    <Card className="mb-8">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-2xl tracking-[-0.02em]">Tripwire</h2>
        <StatusBadge status={s} />
      </div>
      <dl className="grid gap-x-12 lg:grid-cols-2">
        <div>
          <Kv label="Contract">
            <AddressLink value={status.tripwire} />
          </Kv>
          <Kv label="State">
            {s.state === 'armed'
              ? 'Armed'
              : s.reason === 'claimed'
                ? 'Frozen by a claim'
                : 'Frozen by a breach'}
          </Kv>
          {s.state === 'frozen' && (
            <>
              <Kv label="Reason, by">
                <AddressLink value={s.by} />
              </Kv>
              <Kv label="Frozen at ledger">
                {s.ledger.toLocaleString('en-US')}
              </Kv>
            </>
          )}
          <Kv label="Latest ledger">
            {status.latestLedger.toLocaleString('en-US')}
          </Kv>
          <Kv label="Bounty">{formatUnits(status.config.bounty)} XLM</Kv>
        </div>
        <div>
          <Kv label="Tag">{status.config.tag}</Kv>
          <Kv label="Tag hash">
            {status.tagHash ? <Hash value={status.tagHash} /> : 'unset'}
          </Kv>
          <Kv label="Fleet identical">
            {status.identical
              ? 'Yes, every pool resolves to the tag hash'
              : 'No'}
          </Kv>
          <Kv label="Min ledgers left (TTL)">
            {status.ttl.minLedgersLeft === null
              ? 'unknown'
              : status.ttl.minLedgersLeft.toLocaleString('en-US')}
          </Kv>
          <Kv label="Pending patch">
            {status.pending ? (
              <span className="flex flex-col sm:items-end">
                <span>
                  v{status.pending.version} <Hash value={status.pending.hash} />
                </span>
                <span className="text-sm text-deep">
                  eta in <Countdown eta={status.pending.eta} />
                </span>
              </span>
            ) : (
              'None'
            )}
          </Kv>
        </div>
      </dl>
    </Card>
  )
}

function PoolTiles({ pools }: { pools: Array<PoolView> }) {
  return (
    <ul className="grid gap-5 sm:grid-cols-3 lg:gap-8">
      {pools.map((p) => {
        const decoy = p.role === 'decoy'
        return (
          <AirCard
            key={p.address}
            title={`Pool ${p.index}`}
            fact={
              <>
                {decoy
                  ? 'The decoy pool. The exploit runs here first.'
                  : `Production pool ${p.index}. The claim never touched it.`}
                <span className="mt-2 block text-base">
                  <AddressLink
                    value={p.address}
                    className={
                      p.index === 0
                        ? 'text-base text-abyss decoration-abyss/40 hover:decoration-abyss'
                        : 'text-base text-mist decoration-mist/40 hover:decoration-mist'
                    }
                  />
                </span>
              </>
            }
            tone={p.index === 0 ? 'light' : 'dark'}
            scene={
              <FleetPoolScene
                pool={{
                  index: p.index,
                  role: p.role,
                  version: versionLabel(p.version),
                  paused: p.paused,
                  reserves: p.state
                    ? `${formatUnits(p.state.reserveA)} / ${formatUnits(p.state.reserveB)}`
                    : 'unknown',
                }}
              />
            }
          />
        )
      })}
    </ul>
  )
}

