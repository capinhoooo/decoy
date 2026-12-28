import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import { StatusDot } from '@/components/ui/Status'
import { alertSummary, alertTx } from '@/lib/alerts'
import { useAlerts, useProofs, useStatus } from '@/hooks/queries'

function Tile({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-3xl bg-(--page-fg)/8 p-6 ring-1 ring-(--page-fg)/20 sm:p-8">
      <dt className="text-sm leading-5 text-(--page-fg)/80">{label}</dt>
      <dd className="text-2xl leading-8 tracking-[-0.02em] [overflow-wrap:anywhere] text-(--page-fg)">
        {children}
      </dd>
    </div>
  )
}

export default function ProofStrip() {
  const proofs = useProofs()
  const { data } = useStatus()
  const status = data?.data.status
  const critical = useAlerts().data?.find((a) => a.severity === 'critical')
  const criticalTx = critical ? alertTx(critical) : undefined
  const fleetSize = data
    ? data.data.versions.length
    : 1 + proofs.contracts.production.length

  return (
    <section
      aria-labelledby="proof-title"
      className="mx-auto max-w-[1440px] px-5 py-16 sm:px-12 sm:py-24"
    >
      <h2
        id="proof-title"
        className="mb-8 text-3xl leading-9 tracking-[-0.03em] sm:text-5xl sm:leading-[56px]"
      >
        Every claim is on chain.
      </h2>
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Tile label="Claim transaction">
          <TxLink
            hash={proofs.demo.claimTx}
            className="text-(--page-fg) decoration-(--page-fg)/40 hover:decoration-(--page-fg)"
          />
        </Tile>
        <Tile label="Tests">49 contract, 36 ZK, 28 scripts, 375 backend, 39 web</Tile>
        <Tile label="Keeper drill, ledgers to freeze">
          {proofs.breachDrill.ledgersToFreeze}
        </Tile>
        <Tile label="Fleet size">{fleetSize} pools</Tile>
        <Tile label="Tripwire">
          <AddressLink
            value={data?.data.tripwire ?? proofs.contracts.tripwire}
            className="text-(--page-fg) decoration-(--page-fg)/40 hover:decoration-(--page-fg)"
          />
        </Tile>
        <Tile label="Current status">
          <span className="inline-flex items-center gap-3">
            <StatusDot state={status?.state ?? 'unknown'} />
            {status
              ? status.state === 'armed'
                ? 'Armed'
                : 'Frozen'
              : 'Checking'}
          </span>
        </Tile>
        {critical && (
          <Tile
            label={`Latest critical alert, ledger ${critical.ledger.toLocaleString('en-US')}`}
          >
            <span className="block text-lg leading-6">
              {alertSummary(critical)}
            </span>
            {criticalTx && (
              <TxLink
                hash={criticalTx}
                className="text-base text-(--page-fg) decoration-(--page-fg)/40 hover:decoration-(--page-fg)"
              />
            )}
          </Tile>
        )}
      </dl>
    </section>
  )
}
