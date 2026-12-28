import { Card, Pill } from '@/components/ui/Card'
import { cnm } from '@/utils/style'

export type StepState = 'locked' | 'ready' | 'running' | 'done' | 'error'

const label: Record<StepState, string> = {
  locked: 'Waiting',
  ready: 'Ready',
  running: 'Working',
  done: 'Done',
  error: 'Failed',
}

export default function StepCard({
  n,
  id,
  title,
  state,
  children,
}: {
  n: number
  id: string
  title: string
  state: StepState
  children: React.ReactNode
}) {
  return (
    <li id={`step-${id}`} aria-labelledby={`step-${id}-t`}>
      <Card
        className={cnm(
          'flex flex-col gap-4',
          state === 'locked' && 'opacity-60',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <span className="text-sm text-tide">
              {String(n).padStart(2, '0')}
            </span>
            <h3 id={`step-${id}-t`} className="text-3xl tracking-[-0.03em]">
              {title}
            </h3>
          </div>
          <Pill
            tone={
              state === 'done' ? 'sky' : state === 'error' ? 'abyss' : 'outline'
            }
            role="status"
            data-state={state}
          >
            {label[state]}
          </Pill>
        </div>
        {children}
      </Card>
    </li>
  )
}

export function Note({
  children,
  tone = 'plain',
}: {
  children: React.ReactNode
  tone?: 'plain' | 'warn' | 'error'
}) {
  return (
    <p
      role={tone === 'error' ? 'alert' : undefined}
      className={cnm(
        'text-base leading-6',
        tone !== 'plain' && 'rounded-2xl bg-mist p-4 text-abyss',
      )}
    >
      {children}
    </p>
  )
}
