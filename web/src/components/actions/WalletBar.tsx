import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useWalletApi } from '@/components/wallet/context'
import { Button } from '@/components/ui/Button'
import { Pill } from '@/components/ui/Card'
import { formatUnits } from '@/lib/amount'
import { shorten } from '@/lib/explorer'

const LOW_BALANCE = 50_000_000n

export function useBalance(address: string | undefined) {
  return useQuery({
    queryKey: ['balance', address],
    queryFn: async () => (await import('@/lib/tx')).readBalance(address ?? ''),
    enabled: Boolean(address),
    refetchInterval: 15_000,
  })
}

export function useFund(address: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () =>
      (await import('@/lib/tx')).fundWithFriendbot(address ?? ''),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['balance', address] }),
  })
}

/** Why actions are disabled for wallet reasons, or null when the wallet is ready. */
export function useWalletBlock(): string | null {
  const w = useWalletApi()
  if (w.status === 'loading') return 'The wallet is still loading.'
  if (w.status === 'unavailable')
    return 'The wallet failed to load. Reading still works.'
  if (!w.address) return 'Connect a wallet first.'
  if (w.wrongNetwork) return 'Switch your wallet to testnet.'
  return null
}

export default function WalletBar() {
  const w = useWalletApi()
  const balance = useBalance(w.address)
  const fund = useFund(w.address)
  const stroops =
    balance.data === undefined || balance.data === null
      ? null
      : BigInt(balance.data)
  const missing = balance.isSuccess && balance.data === null
  const low = missing || (stroops !== null && stroops < LOW_BALANCE)

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-mist p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-3 text-abyss">
        {w.status === 'unavailable' && (
          <Pill tone="outline">Wallet unavailable</Pill>
        )}
        {w.status === 'loading' && <Pill tone="outline">Loading wallet</Pill>}
        {w.status === 'ready' && !w.address && (
          <span>
            Use a testnet wallet such as{' '}
            <a
              href="https://varialwallet.com"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              Varial
            </a>{' '}
            (formerly Freighter), Albedo or xBull
          </span>
        )}
        {w.address && (
          <>
            <span className="font-mono text-sm" title={w.address}>
              {shorten(w.address)}
            </span>
            <span className="text-sm text-deep">
              {balance.isPending
                ? '...'
                : stroops === null
                  ? 'account not on testnet'
                  : `${formatUnits(stroops.toString(), 7, 2)} XLM`}
            </span>
          </>
        )}
        {w.wrongNetwork && (
          <Pill tone="abyss">Switch your wallet to testnet</Pill>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {w.address && low && (
          <Button
            size="sm"
            variant="primary"
            disabled={fund.isPending}
            onClick={() => fund.mutate()}
          >
            {fund.isPending ? 'Funding...' : 'Fund with friendbot'}
          </Button>
        )}
        {w.status === 'ready' && !w.address && (
          <Button size="sm" onClick={() => void w.connect()}>
            Connect wallet
          </Button>
        )}
        {w.address && (
          <Button
            size="sm"
            variant="white"
            className="ring-1 ring-abyss/15"
            onClick={() => void w.disconnect()}
          >
            Disconnect
          </Button>
        )}
      </div>
      {fund.isError && (
        <p role="alert" className="text-sm text-abyss sm:basis-full">
          Friendbot failed. Try again in a moment.
        </p>
      )}
    </div>
  )
}
