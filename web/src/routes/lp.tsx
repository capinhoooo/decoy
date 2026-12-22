import { createFileRoute } from '@tanstack/react-router'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import DecoyMark from '@/components/DecoyMark'
import AirCard from '@/components/cards/AirCard'
import { LpPoolScene } from '@/components/cards/pages'
import { Card, PageShell, SectionTitle } from '@/components/ui/Card'
import { QueryError, Skeleton, SourceChip } from '@/components/ui/Status'
import { useFleet, useProofs } from '@/hooks/queries'

export const Route = createFileRoute('/lp')({
  head: () => ({ meta: [{ title: 'LPs | Decoy' }] }),
  component: LpPage,
})

function LpPage() {
  const proofs = useProofs()
  const fleet = useFleet()
  const withdraw = proofs.transactions.find(
    (t) => t.label === 'LP withdraw (frozen pool)',
  )
  const swapRefusal = proofs.demo.refusals.find((r) => r.code === 1000)

  return (
    <div className="theme-deep">
      <PageShell>
        <header className="mb-14 flex flex-col items-center text-center">
          <h1 className="h-page max-w-[900px]">
            Your{' '}
            <DecoyMark
              animate="loop"
              className="inline-block h-[0.8em] w-auto align-[-0.02em] text-lagoon"
            />{' '}
            exit stays open
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-7 sm:text-xl sm:leading-8">
            When the fleet freezes, swaps and deposits are refused with #1000
            EnforcedPause. Withdraw is the one path that keeps working.
          </p>
        </header>

        <SectionTitle>Pool state right now</SectionTitle>
        <div className="mb-3">
          <SourceChip source={fleet.data?.source} />
        </div>
        {fleet.isError && !fleet.data ? (
          <QueryError error={fleet.error} />
        ) : fleet.data ? (
          <ul className="mb-16 grid gap-5 sm:grid-cols-3 lg:gap-8">
            {fleet.data.data.pools.map((p) => (
              <AirCard
                key={p.address}
                title={`Pool ${p.index}`}
                fact={
                  <>
                    Pool {p.index}: withdraw is always open.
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
                  <LpPoolScene
                    pool={{
                      index: p.index,
                      role: p.role,
                      version: String(p.version),
                      paused: p.paused,
                      reserves: '',
                    }}
                  />
                }
              />
            ))}
          </ul>
        ) : (
          <div className="mb-16 grid gap-5 sm:grid-cols-3 lg:gap-8">
            <Skeleton className="aspect-[427/571]" />
            <Skeleton className="aspect-[427/571]" />
            <Skeleton className="aspect-[427/571]" />
          </div>
        )}

        <SectionTitle>Proven on testnet</SectionTitle>
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <h3 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
              LP withdraw (frozen pool)
            </h3>
            <p className="mb-4">
              A liquidity provider withdrew after the claim froze the fleet.
            </p>
            {withdraw ? (
              <p>
                Ledger {withdraw.ledger.toLocaleString('en-US')},{' '}
                <TxLink hash={withdraw.hash} />
              </p>
            ) : (
              <p>Not recorded in this proofs file.</p>
            )}
          </Card>
          <Card>
            <h3 className="mb-2 text-2xl tracking-[-0.02em] text-abyss">
              Swap on a frozen pool
            </h3>
            <p className="mb-4">The same pool refused a swap.</p>
            {swapRefusal ? (
              <p>
                Expected{' '}
                <span className="font-mono text-sm">
                  {swapRefusal.expected}
                </span>
                , got{' '}
                <span className="font-mono text-sm">
                  {swapRefusal.error.replace('HostError: ', '')}
                </span>
              </p>
            ) : (
              <p>Not recorded in this proofs file.</p>
            )}
          </Card>
        </div>
      </PageShell>
    </div>
  )
}
