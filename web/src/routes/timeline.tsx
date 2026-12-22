import { createFileRoute } from '@tanstack/react-router'
import type { Phase } from '@/lib/proofs'
import ClaimStory from '@/components/timeline/ClaimStory'
import TimelineHero from '@/components/timeline/TimelineHero'
import { LiveMonitors, RecentActivity } from '@/components/LiveFeed'
import { TxLink } from '@/components/ui/AddressLink'
import { Card, PageShell, SectionTitle } from '@/components/ui/Card'
import { useProofs } from '@/hooks/queries'
import { formatUnits } from '@/lib/amount'
import { groupByPhase, phaseTitles } from '@/lib/proofs'

export const Route = createFileRoute('/timeline')({
  head: () => ({ meta: [{ title: 'Timeline | Decoy' }] }),
  component: TimelinePage,
})

function TimelinePage() {
  const p = useProofs()
  const claim = p.transactions.find((t) => t.hash === p.demo.claimTx)
  const groups = groupByPhase(p.transactions)
  const before = p.demo.before[0] ?? ['0', '0']
  const after = p.demo.after.states[0] ?? ['0', '0']

  return (
    <PageShell>
      <TimelineHero
        txHash={p.demo.claimTx}
        amount={formatUnits(p.bounty)}
        version={Math.max(...p.demo.after.versions)}
      />

      <ClaimStory
        txHash={p.demo.claimTx}
        ledger={claim?.ledger}
        hunter={p.demo.hunter}
        bounty={p.bounty}
        before={before}
        after={after}
        versions={p.demo.after.versions}
      />

      <LiveMonitors />
      <RecentActivity />

      <SectionTitle>Full lifecycle</SectionTitle>
      <div className="mb-24 grid gap-6">
        {(Object.keys(groups) as Array<Phase>).map((phase) => (
          <Card key={phase}>
            <h3 className="mb-4 text-2xl tracking-[-0.02em] text-abyss">
              {phaseTitles[phase]}
            </h3>
            <ul>
              {groups[phase].map((t) => (
                <li
                  key={t.hash}
                  className="flex flex-col gap-1 border-t border-abyss/10 py-3 first:border-t-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6"
                >
                  <span className="text-abyss">{t.label}</span>
                  <span className="flex items-baseline gap-4 text-sm">
                    <span className="text-deep/80">
                      ledger {t.ledger.toLocaleString('en-US')}
                    </span>
                    <TxLink hash={t.hash} />
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>

      <SectionTitle>Refusals the contracts enforce</SectionTitle>
      <Card>
        <ul>
          {p.demo.refusals.map((r) => (
            <li
              key={r.label}
              className="flex flex-col gap-1 border-t border-abyss/10 py-3 first:border-t-0 sm:flex-row sm:justify-between sm:gap-6"
            >
              <span className="text-abyss">{r.label}</span>
              <span className="font-mono text-sm">
                expected {r.expected}, got {r.error.replace('HostError: ', '')}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </PageShell>
  )
}
