import { useState } from 'react'
import type { Keypair } from '@stellar/stellar-sdk'
import type { useClaim } from '@/components/zk/claim/useClaim'
import { Button } from '@/components/ui/Button'
import { AddressLink } from '@/components/ui/AddressLink'
import { Note } from '@/components/zk/claim/StepCard'
import { download, isRecipient } from '@/lib/zk/browser'

const field =
  'h-14 w-full rounded-2xl border-0 bg-mist px-4 font-mono text-sm text-abyss ring-1 ring-abyss/15 placeholder:text-deep/50 focus-visible:ring-2 focus-visible:ring-tide'

export default function RecipientStep({
  c,
  disabled,
}: {
  c: ReturnType<typeof useClaim>
  disabled: boolean
}) {
  const r = c.flow.recipient
  const [mode, setMode] = useState<'new' | 'paste'>('new')
  const [pair, setPair] = useState<Keypair | null>(null)
  const [saved, setSaved] = useState(false)
  const [pasted, setPasted] = useState('')
  const [error, setError] = useState<string | null>(null)
  const value = pasted.trim()

  if (r)
    return (
      <div className="flex flex-col gap-2 text-sm">
        <p>
          Bounty goes to <AddressLink value={r.address} full />
        </p>
        {r.secret && (
          <>
            <Note tone="warn">
              This account was made in your browser. Its secret key lives only
              in this tab, so download it now. Without it the bounty is stuck.
            </Note>
            <div>
              <Button
                variant="light"
                size="sm"
                onClick={() =>
                  r.secret &&
                  download(
                    'decoy-zk-recipient.json',
                    JSON.stringify(
                      { publicKey: r.address, secret: r.secret },
                      null,
                      2,
                    ) + '\n',
                  )
                }
              >
                Download secret key
              </Button>
            </div>
          </>
        )}
        {r.existedBefore === true && (
          <Note tone="warn">
            This account already exists on testnet, so it may be linked to you.
          </Note>
        )}
      </div>
    )

  return (
    <div className="flex flex-col gap-4">
      <p>
        Where the bounty goes. A brand-new account has no history, which is the
        point. The bounty is XLM, so it creates the account.
      </p>
      <div
        role="radiogroup"
        aria-label="Recipient type"
        className="flex flex-wrap gap-3"
      >
        {(['new', 'paste'] as const).map((m) => (
          <Button
            key={m}
            role="radio"
            aria-checked={mode === m}
            variant={mode === m ? 'primary' : 'light'}
            size="sm"
            onClick={() => setMode(m)}
          >
            {m === 'new' ? 'Generate a brand-new account' : 'Paste an address'}
          </Button>
        ))}
      </div>
      {mode === 'new' ? (
        <div className="flex flex-col gap-3">
          {pair ? (
            <>
              <p className="text-sm">
                Public key{' '}
                <span className="font-mono break-all" data-testid="new-account">
                  {pair.publicKey()}
                </span>
              </p>
              <Button
                variant="light"
                size="sm"
                className="self-start"
                onClick={() =>
                  download(
                    'decoy-zk-recipient.json',
                    JSON.stringify(
                      { publicKey: pair.publicKey(), secret: pair.secret() },
                      null,
                      2,
                    ) + '\n',
                  )
                }
              >
                Download secret key
              </Button>
              <label className="flex items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={saved}
                  onChange={(e) => setSaved(e.target.checked)}
                />
                I saved the secret key. Without it the bounty is lost.
              </label>
              <div>
                <Button
                  disabled={disabled || !saved}
                  onClick={() =>
                    void c.setRecipient(pair.publicKey(), pair.secret())
                  }
                >
                  Use this account
                </Button>
              </div>
            </>
          ) : (
            <div>
              <Button
                disabled={disabled}
                onClick={() => setPair(c.generateAccount())}
              >
                Generate account
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <label htmlFor="recipient" className="text-sm text-deep">
            G address or C smart account
          </label>
          <input
            id="recipient"
            className={field}
            value={pasted}
            placeholder="G... or C..."
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setPasted(e.target.value)
              setError(null)
            }}
          />
          {error && <Note tone="error">{error}</Note>}
          <div>
            <Button
              disabled={disabled}
              onClick={() => {
                if (!isRecipient(value))
                  return setError('That is not a valid G or C address.')
                void c.setRecipient(value, null)
              }}
            >
              Use this address
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
