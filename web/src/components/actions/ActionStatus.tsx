import type { ActionState } from '@/hooks/useContractAction'
import { Button } from '@/components/ui/Button'
import { TxLink } from '@/components/ui/AddressLink'
import { useFund } from '@/components/actions/WalletBar'
import { useWalletApi } from '@/components/wallet/context'

const progress: Partial<Record<ActionState['phase'], string>> = {
  preparing: 'Simulating on testnet...',
  signing: 'Approve the transaction in your wallet.',
  sending: 'Sending and waiting for the ledger...',
}

export default function ActionStatus({
  state,
  onConfirm,
  onCancel,
  confirmLabel = 'Send transaction',
  success,
  simulatedNote,
}: {
  state: ActionState
  onConfirm?: () => void
  onCancel?: () => void
  confirmLabel?: string
  success?: string
  simulatedNote?: string
}) {
  const w = useWalletApi()
  const fund = useFund(w.address)
  if (state.phase === 'idle') return <div aria-live="polite" />

  return (
    <div aria-live="polite" className="mt-4 rounded-2xl bg-mist p-4 text-abyss">
      <p className="mb-1 text-sm text-deep">{state.label}</p>
      {progress[state.phase] && <p>{progress[state.phase]}</p>}
      {state.phase === 'simulated' && (
        <div className="flex flex-col gap-3">
          <p>
            Simulation passed. {simulatedNote}
            {/* A void call (claim, bump) previews as "null": nothing to show. */}
            {state.preview && state.preview !== 'null' && (
              <>
                {' '}
                Result: <span className="font-mono">{state.preview}</span>
              </>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onConfirm}>
              {confirmLabel}
            </Button>
            <Button
              size="sm"
              variant="white"
              className="ring-1 ring-abyss/15"
              onClick={onCancel}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {state.phase === 'success' && state.hash && (
        <p>
          {success ?? 'Done.'} <TxLink hash={state.hash} />
        </p>
      )}
      {state.phase === 'error' && (
        <div role="alert" className="flex flex-col gap-2">
          <p>{state.message}</p>
          {state.hash && <TxLink hash={state.hash} />}
          {state.needsFunds && (
            <div>
              <Button
                size="sm"
                disabled={fund.isPending}
                onClick={() => fund.mutate()}
              >
                {fund.isPending ? 'Funding...' : 'Fund with friendbot'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
