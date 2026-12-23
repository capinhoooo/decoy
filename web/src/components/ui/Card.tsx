import LabelPill from '@/components/ui/LabelPill'
import { cnm } from '@/utils/style'

export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...props}
      className={cnm(
        'rounded-3xl bg-white p-6 text-deep [&_h2]:text-abyss [&_h3]:text-abyss shadow-[0_0_4px_rgba(11,42,61,0.12)] sm:p-8',
        className,
      )}
    />
  )
}

export function Pill({
  className,
  tone = 'white',
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & {
  tone?: 'white' | 'sky' | 'abyss' | 'outline'
}) {
  const tones = {
    white: 'bg-white text-abyss',
    sky: 'bg-sky text-abyss',
    abyss: 'bg-abyss text-mist',
    outline: 'ring-1 ring-current/30',
  }
  return (
    <span
      {...props}
      className={cnm(
        'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm leading-5 font-medium',
        tones[tone],
        className,
      )}
    />
  )
}

export function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-[1440px] px-5 pt-28 pb-8 sm:px-12 sm:pt-36">
      {children}
    </main>
  )
}

export function PageHeader({
  kicker,
  title,
  children,
}: {
  kicker: string
  title: string
  children?: React.ReactNode
}) {
  return (
    <header className="mb-12 max-w-4xl sm:mb-16">
      <Pill className="mb-6">{kicker}</Pill>
      <h1 className="h-page">{title}</h1>
      {children && (
        <p className="mt-6 max-w-2xl text-lg leading-7 sm:text-xl sm:leading-8">
          {children}
        </p>
      )}
    </header>
  )
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <LabelPill>{children}</LabelPill>
    </div>
  )
}
