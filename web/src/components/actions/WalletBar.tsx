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

