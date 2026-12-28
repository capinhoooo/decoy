import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { fetchNullifier } from '@/lib/api'
import { parseNullifierInput, recorded } from '@/lib/zk'
import { Button } from '@/components/ui/Button'
import { Card, Pill } from '@/components/ui/Card'

const field =
  'h-14 w-full rounded-2xl border-0 bg-mist px-4 font-mono text-sm text-abyss ring-1 ring-abyss/15 placeholder:text-deep/50 focus-visible:ring-2 focus-visible:ring-tide'

export default function NullifierCheck() {
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState<string | null>(null)
  const m = useMutation({ mutationFn: fetchNullifier })

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const r = parseNullifierInput(value)
    if (!r.ok) {
      setInvalid(r.error)
      m.reset()
      return
    }
    setInvalid(null)
    m.mutate(r.hash)
  }

  return (
    <Card>
      <p className="mb-5 max-w-2xl">
        A claim spends its nullifier hash, so the same note cannot claim twice.
        Paste a hash to see whether it has been spent. The check looks up the
        hash only; it cannot tell which note it came from.
      </p>
      <p className="mb-5 max-w-2xl text-sm">
        The API sees your IP next to the hash you check. Your own note's hash
        stays secret until you claim, so don't paste it here before then.
      </p>
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <label htmlFor="nullifier" className="text-sm text-deep">
          Nullifier hash (64 hex characters)
        </label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            id="nullifier"
            name="nullifier"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setInvalid(null)
            }}
            placeholder="64 hex characters"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={invalid ? 'nullifier-err' : undefined}
            className={field}
          />
          <Button type="submit" disabled={m.isPending} className="h-14">
            {m.isPending ? 'Checking...' : 'Check'}
          </Button>
        </div>
        <div>
          <button
            type="button"
            onClick={() => {
              setValue(recorded.zk.nullifierHash)
              setInvalid(null)
              m.reset()
            }}
            className="text-sm text-tide underline decoration-current/30 underline-offset-4 hover:decoration-current"
          >
            Use the hash from the recorded claim
          </button>
        </div>
        {invalid && (
          <p id="nullifier-err" role="alert" className="text-sm text-abyss">
            {invalid}
          </p>
        )}
      </form>
      <div
        aria-live="polite"
        className={m.isError || m.data ? 'mt-6' : undefined}
      >
        {m.isError && (
          <p role="alert" className="rounded-2xl bg-mist p-4 text-abyss">
            {m.error.message}
          </p>
        )}
        {m.data && (
          <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-mist p-4 text-abyss">
            <Pill tone={m.data.spent ? 'abyss' : 'sky'}>
              {m.data.spent ? 'Spent' : 'Not spent'}
            </Pill>
            <span>
              {m.data.spent
                ? 'A claim has used this nullifier hash.'
                : 'No claim has used this nullifier hash.'}
            </span>
            {m.data.source === 'recorded' && (
              <Pill tone="outline">From recorded proof</Pill>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}
