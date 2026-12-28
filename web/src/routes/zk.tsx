import { createFileRoute } from '@tanstack/react-router'
import { useZk } from '@/hooks/queries'
import { Card, PageShell, Pill } from '@/components/ui/Card'
import { LinkButton } from '@/components/ui/Button'
import { ExploreHeader, Section } from '@/components/ui/Explore'
import { Claims, Events } from '@/components/zk/Activity'
import Costs from '@/components/zk/Costs'
import FleetState from '@/components/zk/FleetState'
import HunterSteps from '@/components/zk/HunterSteps'
import Limits from '@/components/zk/Limits'
import NullifierCheck from '@/components/zk/NullifierCheck'
import SourceChip, { sourceNote } from '@/components/zk/SourceChip'

export const Route = createFileRoute('/zk')({
  head: () => ({ meta: [{ title: 'Anonymous claims | Decoy' }] }),
  component: ZkPage,
})

const perks = [
  {
    title: 'No link to you',
    body: 'The chain records that someone with a valid note claimed, not which account found the bug.',
  },
  {
    title: 'A fresh payout address',
    body: 'The bounty can go to an account that has never transacted, as long as it is paid in XLM.',
  },
  {
    title: 'A relayer pays the fees',
    body: 'Announce, deploy and claim need no signature from you, so your account never appears on them.',
  },
]

function ZkPage() {
  const { data } = useZk()
  const { view } = data
  const note = sourceNote(data)
  const chip = <SourceChip data={data} />
  return (
    <PageShell>
      <ExploreHeader before="Anonymous" after="claims">
        <Pill tone="white">Stellar {view.network}</Pill>
        <Pill tone="white">Beta, no third-party audit</Pill>
        {chip}
      </ExploreHeader>

      <Card className="mb-6 flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="mb-1 text-2xl tracking-[-0.02em]">
            Claim anonymously, in your browser
          </h2>
          <p className="max-w-2xl text-base leading-6">
            Make a note, prove in a background worker and claim to a fresh
            address. You sign one transaction, the commit.
          </p>
        </div>
        <LinkButton to="/zk/claim">Start a claim</LinkButton>
      </Card>

      <Card className="mb-14">
        <p className="max-w-3xl text-xl leading-8 text-abyss">
          An anonymous claim collects a bounty without tying it to your account.
          You prove in zero knowledge that you hold a note committed before the
          exploit was announced, and a relayer submits the claim, so the payout
          can go to a brand-new address.
        </p>
        <ul className="mt-8 grid gap-6 sm:grid-cols-3">
          {perks.map((p) => (
            <li key={p.title}>
              <h2 className="mb-2 text-2xl tracking-[-0.02em]">{p.title}</h2>
              <p className="text-base leading-6">{p.body}</p>
            </li>
          ))}
        </ul>
        <p className="mt-8 max-w-3xl text-base leading-6">
          Whitehats often cannot afford to be named: a bug in a live protocol
          can make you a suspect or a target. The tripwire is unchanged. A
          separate claimer contract acts as the hunter towards it.
        </p>
      </Card>

      <Section id="state-title" title="Fleet state" aside={chip}>
        {note && <p className="mb-5 max-w-2xl text-sm">{note}</p>}
        <FleetState view={view} />
      </Section>

      <Section id="events-title" title="Event timeline">
        <Events events={view.events} />
      </Section>

      <Section id="claims-title" title="Claims">
        <Claims claims={view.claims} />
      </Section>

      <Section id="nullifier-title" title="Check a nullifier">
        <NullifierCheck />
      </Section>

      <Section id="flow-title" title="How a hunter claims">
        <HunterSteps />
      </Section>

      <Section id="cost-title" title="Cost against the limits">
        <Costs view={view} />
      </Section>

      <Section id="limits-title" title="Limits">
        <Limits />
      </Section>
    </PageShell>
  )
}
