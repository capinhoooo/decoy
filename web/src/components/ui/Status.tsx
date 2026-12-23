import type { FleetStatus, Sourced } from '@/lib/types'
import { Pill } from '@/components/ui/Card'
import { cnm } from '@/utils/style'

export function StatusDot({
  state,
  className,
}: {
  state: FleetStatus['state'] | 'unknown'
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cnm(
        'inline-block size-2.5 rounded-full bg-current',
        state === 'armed' && 'live-dot',
        state === 'unknown' && 'opacity-40',
        className,
      )}
    />
  )
}

export function StatusBadge({ status }: { status: FleetStatus | undefined }) {
  const state = status?.state ?? 'unknown'
  const label = status
    ? status.state === 'armed'
      ? 'Armed'
      : 'Frozen'
    : 'Checking'
  return (
    <Pill tone={state === 'frozen' ? 'abyss' : 'sky'}>
      <StatusDot
        state={state}
        className={state === 'armed' ? 'text-tide' : undefined}
      />
      {label}
    </Pill>
  )
}

export function SourceChip({
  source,
}: {
  source: Sourced<unknown>['source'] | undefined
}) {
  if (source !== 'rpc') return null
  return (
    <Pill tone="outline" role="status" className="text-sm">
      live from RPC (backend offline)
    </Pill>
  )
}

export function QueryError({ error }: { error: unknown }) {
  return (
    <div role="alert" className="rounded-3xl bg-white p-8 text-abyss">
      Could not read the chain:{' '}
      {error instanceof Error ? error.message : 'unknown error'}
    </div>
  )
}

export function Skeleton({
  className,
  label = 'Reading from testnet...',
}: {
  className?: string
  label?: string
}) {
  return (
    <div
      role="status"
      className={cnm(
        'flex animate-pulse items-center justify-center rounded-3xl bg-white/90 text-sm text-abyss',
        className,
      )}
    >
      {label}
    </div>
  )
}
