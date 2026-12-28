import { LinkButton } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { TxLink } from '@/components/ui/AddressLink'
import { formatUnits } from '@/lib/amount'
import { formatMillions, recorded, recordedView } from '@/lib/zk'

export default function HomeTeaser() {
  const l = recordedView().limits
  return (
    <section
      aria-labelledby="zk-title"
      className="mx-auto grid max-w-[1440px] items-center gap-10 px-5 py-16 sm:px-12 sm:py-24 lg:grid-cols-2 lg:gap-16"
    >
      <div>
        <h2
          id="zk-title"
          className="text-3xl leading-9 tracking-[-0.03em] sm:text-5xl sm:leading-[56px]"
        >
          Claim without a name.
        </h2>
        <p className="mt-6 max-w-xl text-lg leading-7 sm:text-xl sm:leading-8">
          A hunter can prove they hold a valid note without saying which account
          found the bug. A relayer pays the fee and the bounty lands on a fresh
          address. It has run once on testnet, on a beta verifier that has not
          been audited.
        </p>
        <div className="mt-8">
          <LinkButton to="/zk" variant="primary">
            How anonymous claims work
          </LinkButton>
        </div>
      </div>
      <Card>
        <dl>
          <Kv label="Paid to a brand-new account">
            {formatUnits(recorded.bounty)} XLM
          </Kv>
          <Kv label="Verified on chain, instructions">
            {l.claimInstructions === null
              ? 'n/a'
              : `${formatMillions(l.claimInstructions)} of ${formatMillions(l.instructionLimit)}`}
          </Kv>
          <Kv label="Anonymity set in the testnet run">
            {recorded.zk.anonymitySet}
          </Kv>
          <Kv label="Claim transaction">
            <TxLink hash={recorded.zk.claimTx} />
          </Kv>
        </dl>
      </Card>
    </section>
  )
}
