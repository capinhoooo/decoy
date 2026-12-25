import { useVerify } from '@/hooks/queries'
import { Card, Pill } from '@/components/ui/Card'
import { Cmd } from '@/components/ui/Code'
import { QueryError, Skeleton, StatusDot } from '@/components/ui/Status'
import { shorten } from '@/lib/explorer'
import { cnm } from '@/utils/style'

/** Long hashes inside a value are shortened; the full value stays in the title. */
const short = (v: string) => v.replace(/[0-9a-f]{64}/g, (h) => shorten(h, 8, 6))

export default function LiveVerify() {
  const q = useVerify()

  if (q.isPending)
    return <Skeleton className="mb-16 h-64" label="Checking testnet..." />
  if (q.isError) return <QueryError error={q.error} />

  const v = q.data
  return (
    <Card className="mb-16">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {v ? (
          <Pill tone={v.verified ? 'sky' : 'abyss'} role="status">
            <StatusDot
              state={v.verified ? 'armed' : 'frozen'}
              className={v.verified ? 'text-tide' : undefined}
            />
            {v.verified ? 'Verified source' : 'Mismatch found'}
          </Pill>
        ) : (
          <Pill tone="outline" role="status">
            API not reachable: run the script below
          </Pill>
        )}
        {v && (
          <span className="text-sm text-deep">
            checked live at ledger {v.latestLedger.toLocaleString('en-US')}
          </span>
        )}
      </div>
      <p className="mb-5 max-w-2xl">
        The API reads the chain every 30 seconds and compares it with the
        Stellar Registry and with this repo&apos;s build hashes. Both scripts
        below need no key: the first checks the same things, and more, from your
        machine; the second rebuilds the contracts and compares the hashes
        inside the pinned stellar-cli image (SEP-58).
      </p>
      {v && (
        <ul className="mb-6">
          {v.checks.map((c) => (
            <li
              key={c.id}
              className="flex flex-col gap-1 border-t border-abyss/10 py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
            >
              <span className="flex items-center gap-3 text-abyss">
                <span
                  aria-hidden="true"
                  className={cnm(
                    'grid size-6 shrink-0 place-items-center rounded-full text-xs',
                    c.ok ? 'bg-tide text-white' : 'bg-abyss text-white',
                  )}
                >
                  {c.ok ? '✓' : '✕'}
                </span>
                <span>
                  <span className="sr-only">{c.ok ? 'Pass: ' : 'Fail: '}</span>
                  {c.label}
                </span>
              </span>
              <code
                title={c.actual}
                className="min-w-0 text-sm text-deep [overflow-wrap:anywhere] sm:text-right"
              >
                {short(c.actual)}
              </code>
            </li>
          ))}
        </ul>
      )}
      <div className="grid gap-2">
        <Cmd>bun run verify</Cmd>
        <Cmd>bun run reproduce</Cmd>
      </div>
    </Card>
  )
}
