import type { PoolView } from '@/lib/types'
import ActionStatus from '@/components/actions/ActionStatus'
import WalletBar, { useWalletBlock } from '@/components/actions/WalletBar'
import WalletScope from '@/components/wallet/WalletScope'
import { Button } from '@/components/ui/Button'
import { Card, SectionTitle } from '@/components/ui/Card'
import { AddressLink } from '@/components/ui/AddressLink'
import { useFleet } from '@/hooks/queries'
import { useContractAction } from '@/hooks/useContractAction'
import { ratioAtLeast } from '@/lib/amount'

function pokeBlock(pool: PoolView, armed: boolean): string | null {
  if (!armed) return 'The fleet is frozen.'
  if (!pool.health || !pool.checkpoint) return 'Pool health is unknown.'
  const { health: h, checkpoint: c } = pool
  const equal = BigInt(h.num) * BigInt(c.den) === BigInt(c.num) * BigInt(h.den)
  if (equal || !ratioAtLeast(h, c))
    return 'Value per share has not risen above the checkpoint.'
  return null
}

function tripBlock(pool: PoolView, armed: boolean): string | null {
  if (!armed) return 'The fleet is already frozen.'
  if (pool.breached === null) return 'Breach state is unknown.'
  if (!pool.breached) return 'Pool is not below its checkpoint.'
  return null
}

