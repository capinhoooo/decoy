import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SavedCommit } from '@/lib/commits'
import ActionStatus from '@/components/actions/ActionStatus'
import WalletBar, { useWalletBlock } from '@/components/actions/WalletBar'
import WalletScope from '@/components/wallet/WalletScope'
import { useWalletApi } from '@/components/wallet/context'
import { Button } from '@/components/ui/Button'
import { Card, SectionTitle } from '@/components/ui/Card'
import { AddressLink } from '@/components/ui/AddressLink'
import { useStatus } from '@/hooks/queries'
import { useContractAction } from '@/hooks/useContractAction'
import { fetchCommitment } from '@/lib/api'
import { randomSalt } from '@/lib/commitment'
import { loadCommits, removeCommit, saveCommit } from '@/lib/commits'
import { errorGuide } from '@/lib/errors'
import { shorten } from '@/lib/explorer'

const CONTRACT = /^C[A-Z2-7]{55}$/
const SALT = /^[0-9a-f]{64}$/i
const field =
  'h-14 w-full rounded-2xl border-0 bg-mist px-4 font-mono text-sm text-abyss ring-1 ring-abyss/15 placeholder:text-deep/50 focus-visible:ring-2 focus-visible:ring-tide'

const notWasmGuide = errorGuide.find((g) => g.code === 19)

function CommitRow({
  commit,
  claim,
  armed,
  onForget,
}: {
  commit: SavedCommit
  claim: ReturnType<typeof useContractAction>
  armed: boolean
  onForget: () => void
}) {
  const wallet = useWalletApi()
  const walletBlock = useWalletBlock()
  const chain = useQuery({
    queryKey: ['commit', commit.commitment],
    queryFn: () => fetchCommitment(commit.hunter, commit.exploit, commit.salt),
    refetchInterval: 8_000,
  })
  const ledger = useQuery({
    queryKey: ['ledger'],
    queryFn: async () => (await import('@/lib/rpc')).latestLedger(),
    refetchInterval: 4_000,
  })
  const at = chain.data?.data.committedAt ?? null

  let block: string | null = walletBlock
  if (!block && wallet.address !== commit.hunter) {
    block = `Connect ${shorten(commit.hunter)}, the wallet that committed.`
  } else if (!block && !armed) block = 'The fleet is frozen.'
  else if (!block && chain.isPending) block = 'Checking the commit on chain.'
  else if (!block && at === null)
    block = 'No live commit on chain. It expired or was already used.'
  else if (
    !block &&
    ledger.data !== undefined &&
    at !== null &&
    ledger.data < at + 1
  ) {
    block = 'Wait one ledger after the commit.'
  }

  return (
    <li className="flex flex-col gap-3 rounded-2xl ring-1 ring-abyss/10 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <AddressLink value={commit.exploit} />
          <p className="text-sm text-deep">
            {at === null
              ? 'not live on chain'
              : `committed at ledger ${at.toLocaleString('en-US')}`}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={block !== null || claim.busy}
            onClick={() =>
              void claim.run(`Claim with ${shorten(commit.exploit)}`, {
                method: 'claim',
                args: [
                  { t: 'address', v: commit.hunter },
                  { t: 'address', v: commit.exploit },
                  { t: 'bytes', v: commit.salt },
                ],
              })
            }
          >
            Claim
          </Button>
          <Button
            size="sm"
            variant="white"
            className="ring-1 ring-abyss/15"
            onClick={onForget}
          >
            Forget
          </Button>
        </div>
      </div>
      {block && <p className="text-sm text-deep">{block}</p>}
    </li>
  )
}

