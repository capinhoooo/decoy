import { createFileRoute } from '@tanstack/react-router'
import { Card, PageShell, Pill } from '@/components/ui/Card'
import { ExploreHeader } from '@/components/ui/Explore'
import { LinkButton } from '@/components/ui/Button'
import ClaimFlow from '@/components/zk/claim/ClaimFlow'

export const Route = createFileRoute('/zk_/claim')({
  head: () => ({ meta: [{ title: 'Claim anonymously | Decoy' }] }),
  component: ClaimPage,
})

function ClaimPage() {
  return (
    <PageShell>
      <ExploreHeader before="Claim" after="anonymously">
        <Pill tone="white">Stellar testnet</Pill>
        <Pill tone="white">Beta, no third-party audit</Pill>
      </ExploreHeader>

      <Card className="mb-10">
        <p className="max-w-3xl text-xl leading-8 text-abyss">
          Everything runs in this tab: your note, the proof and the recipient
          key are made here and never sent anywhere. The only thing you sign is
          the commit. A relayer sends the rest, so your account never touches
          the bug.
        </p>
        <ul className="mt-6 grid max-w-3xl gap-2 text-base leading-6">
          <li>
            The account that signs the commit is public. Use one you are happy
            to have seen next to the claimer.
          </li>
          <li>
            The relayer sees your IP address. Use Tor or a VPN if that matters.
          </li>
          <li>
            Roots and announcements expire after a day, so do it in one sitting.
          </li>
        </ul>
        <div className="mt-6">
          <LinkButton to="/zk" variant="light" size="sm">
            Back to the live view
          </LinkButton>
        </div>
      </Card>

      <section aria-label="Claim anonymously" className="mb-14">
        <ClaimFlow />
      </section>
    </PageShell>
  )
}
