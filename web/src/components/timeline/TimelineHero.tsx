import { shorten } from '@/lib/explorer'
import { cnm } from '@/utils/style'

function Chip({
  className,
  children,
}: {
  className: string
  children: React.ReactNode
}) {
  return (
    <div
      className={cnm(
        'chip-bob absolute rounded-2xl px-5 py-3.5 text-lg font-semibold shadow-[0_10px_30px_rgba(11,42,61,0.18)]',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Left-aligned title with tilted chips that bob on the right. Real values only. */
export default function TimelineHero({
  txHash,
  amount,
  version,
}: {
  txHash: string
  amount: string
  version: number
}) {
  return (
    <header className="mb-20 grid items-center gap-10 lg:mb-28 lg:grid-cols-2">
      <div>
        <h1 className="h-display max-w-[640px]">
          One transaction. Three effects.
        </h1>
        <p className="mt-6 max-w-xl text-lg leading-7 sm:text-xl sm:leading-8">
          The exploit runs, the bounty pays and every pool freezes inside one
          claim. Each step is a recorded testnet transaction.
        </p>
      </div>
      <div aria-hidden="true" className="relative hidden h-[360px] lg:block">
        <Chip className="top-4 left-6 -rotate-6 bg-abyss font-mono text-mist [animation-delay:0s]">
          {shorten(txHash, 8, 6)}
        </Chip>
        <Chip className="top-32 right-4 rotate-6 bg-lagoon text-abyss [animation-delay:-1s]">
          +{amount} XLM
        </Chip>
        <Chip className="bottom-6 left-24 -rotate-3 bg-sky text-abyss [animation-delay:-2s]">
          v{version} frozen
        </Chip>
      </div>
      <div className="flex flex-wrap gap-3 lg:hidden">
        <span className="rounded-full bg-abyss px-4 py-2 font-mono text-sm text-mist">
          {shorten(txHash, 8, 6)}
        </span>
        <span className="rounded-full bg-lagoon px-4 py-2 text-sm font-semibold text-abyss">
          +{amount} XLM
        </span>
        <span className="rounded-full bg-sky px-4 py-2 text-sm font-semibold text-abyss">
          v{version} frozen
        </span>
      </div>
    </header>
  )
}
