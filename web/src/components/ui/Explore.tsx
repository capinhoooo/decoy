import DecoyMark from '@/components/DecoyMark'
import LabelPill from '@/components/ui/LabelPill'
import { Pill } from '@/components/ui/Card'
import { cnm } from '@/utils/style'

/** Centered explore-style title: "The [mark] fleet, live" plus a row of status pills. */
export function ExploreHeader({
  before,
  after,
  children,
}: {
  before: string
  after: string
  children?: React.ReactNode
}) {
  return (
    <header className="mb-12 flex flex-col items-center text-center sm:mb-16">
      <h1 className="h-page max-w-[900px]">
        {before}{' '}
        <DecoyMark
          animate="loop"
          className="inline-block h-[0.8em] w-auto align-[-0.02em] text-lagoon"
        />{' '}
        {after}
      </h1>
      {children && (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {children}
        </div>
      )}
    </header>
  )
}

export function Section({
  id,
  title,
  aside,
  children,
}: {
  id: string
  title: string
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section aria-labelledby={id} className="mb-14">
      <div className="mb-5 flex items-center justify-between gap-4">
        <LabelPill id={id}>{title}</LabelPill>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function IconDisc({
  children,
  tone = 'sky',
}: {
  children: React.ReactNode
  tone?: 'sky' | 'abyss'
}) {
  return (
    <span
      aria-hidden="true"
      className={cnm(
        'flex size-11 items-center justify-center rounded-full text-sm font-semibold',
        tone === 'sky' ? 'bg-sky text-abyss' : 'bg-abyss text-mist',
      )}
    >
      {children}
    </span>
  )
}

export const tableShell =
  'overflow-x-auto rounded-3xl bg-white shadow-[0_0_4px_rgba(11,42,61,0.12)]'
export const th = 'px-5 py-4 text-sm font-medium text-deep/70'
export const row =
  'h-16 border-t border-abyss/10 align-middle transition-colors duration-[400ms] ease-spring hover:bg-mist'
export const td = 'px-5 py-4'

export { Pill }
