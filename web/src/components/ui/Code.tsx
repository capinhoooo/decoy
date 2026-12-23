import { cnm } from '@/utils/style'

export function CodeBlock({
  children,
  className,
}: {
  children: string
  className?: string
}) {
  return (
    <pre
      tabIndex={0}
      className={cnm(
        'overflow-x-auto rounded-2xl bg-abyss p-5 text-sm leading-6 text-mist sm:p-6',
        className,
      )}
    >
      <code>{children}</code>
    </pre>
  )
}

export function Cmd({ children }: { children: string }) {
  return (
    <code className="block rounded-xl bg-abyss px-4 py-3 text-sm break-all whitespace-pre-wrap text-mist">
      <span aria-hidden="true" className="mr-2 select-none text-lagoon">
        $
      </span>
      {children}
    </code>
  )
}

export function Kv({
  label,
  children,
  className,
}: {
  label: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cnm(
        '-mx-3 flex min-h-14 flex-col justify-center gap-1 rounded-xl border-t border-abyss/10 px-3 py-3 transition-colors duration-[400ms] ease-spring first:border-t-0 hover:bg-mist sm:flex-row sm:items-center sm:justify-between sm:gap-6',
        className,
      )}
    >
      <dt className="shrink-0 text-sm text-deep/80">{label}</dt>
      <dd className="min-w-0 text-base text-abyss sm:text-right">{children}</dd>
    </div>
  )
}
