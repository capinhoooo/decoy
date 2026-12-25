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
/** G, C (56 chars), M (69) or W (69, CAP-84) strkeys; the SDK checks the checksum on use. */
const PAY_TO = /^([GC][A-Z2-7]{55}|[MW][A-Z2-7]{68})$/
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
  const [payTo, setPayTo] = useState('')
  const to = payTo.trim()
  const toOk = to === '' || PAY_TO.test(to)

  let block: string | null = walletBlock
  if (!block && !toOk)
    block = 'The payout address is not a G, M, C or W address.'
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
                method: to ? 'claim_to' : 'claim',
                args: [
                  { t: 'address', v: commit.hunter },
                  { t: 'address', v: commit.exploit },
                  { t: 'bytes', v: commit.salt },
                  ...(to ? [{ t: 'address' as const, v: to }] : []),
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
      <label className="flex flex-col gap-1 text-sm text-deep">
        Pay the bounty to (optional): an exchange deposit address, M… or W…
        <input
          className={field}
          value={payTo}
          onChange={(e) => setPayTo(e.target.value)}
          placeholder={`Empty pays ${shorten(commit.hunter)}`}
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      {block && <p className="text-sm text-deep">{block}</p>}
    </li>
  )
}

function Flow() {
  const wallet = useWalletApi()
  const walletBlock = useWalletBlock()
  const status = useStatus()
  const armed = status.data?.data.status.state === 'armed'
  const [exploit, setExploit] = useState('')
  const [salt, setSalt] = useState('')
  const [commits, setCommits] = useState<Array<SavedCommit>>([])
  const pendingCommit = useRef<SavedCommit | null>(null)

  useEffect(() => {
    setSalt(randomSalt())
    setCommits(loadCommits())
  }, [])

  const commitAction = useContractAction({
    onSuccess: () => {
      if (pendingCommit.current) setCommits(saveCommit(pendingCommit.current))
    },
  })
  const claimAction = useContractAction({ requireConfirm: true })
  const [preparing, setPreparing] = useState(false)
  const [commitNote, setCommitNote] = useState<string | null>(null)

  const exploitOk = CONTRACT.test(exploit)
  const saltOk = SALT.test(salt)
  const hash = useQuery({
    queryKey: ['exploit-hash', exploit],
    queryFn: async () => (await import('@/lib/rpc')).readExploitHash(exploit),
    enabled: exploitOk,
    staleTime: 30_000,
  })
  const hashResult = hash.data

  const commitBlock =
    walletBlock ??
    (!armed
      ? 'The fleet is frozen.'
      : !exploitOk
        ? 'Enter the exploit contract address.'
        : !saltOk
          ? 'Salt must be 64 hex characters.'
          : !hashResult
            ? 'Reading the exploit from chain.'
            : !hashResult.ok
              ? 'The exploit must be a deployed Wasm contract.'
              : null)

  const commit = async () => {
    if (!wallet.address || !hashResult?.ok) return
    setCommitNote(null)
    setPreparing(true)
    try {
      const cur = await fetchCommitment(
        wallet.address,
        exploit,
        salt.toLowerCase(),
      )
      const entry: SavedCommit = {
        hunter: wallet.address,
        exploit,
        salt: salt.toLowerCase(),
        commitment: cur.data.commitment,
        savedAt: Date.now(),
      }
      if (cur.data.committedAt !== null) {
        setCommits(saveCommit(entry))
        setCommitNote(
          'This commitment is already on chain. Saved it here so you can claim.',
        )
        return
      }
      pendingCommit.current = entry
      await commitAction.run('Commit', {
        method: 'commit',
        args: [
          { t: 'address', v: wallet.address },
          { t: 'bytes', v: entry.commitment },
          { t: 'bytes', v: hashResult.hash },
        ],
      })
    } catch (e) {
      setCommitNote(
        e instanceof Error ? e.message : 'Could not compute the commitment.',
      )
    } finally {
      setPreparing(false)
    }
  }

  return (
    <Card className="mb-16">
      <p className="mb-5 max-w-3xl">
        For an exploit you already deployed with the plugin or the CLI. The
        connected wallet is the hunter. Signing happens only in your wallet, and
        every claim is simulated before you can send it.
      </p>
      <WalletBar />

      <div className="mt-6 grid gap-5">
        <div>
          <label htmlFor="h-exploit" className="mb-2 block text-sm text-deep">
            Exploit contract (C...)
          </label>
          <input
            id="h-exploit"
            value={exploit}
            onChange={(e) => setExploit(e.target.value.trim())}
            placeholder="C..."
            autoComplete="off"
            spellCheck={false}
            className={field}
          />
          <div aria-live="polite" className="mt-2 text-sm text-abyss">
            {exploitOk && hash.isPending && 'Reading the exploit from chain...'}
            {hashResult?.ok && (
              <>
                Wasm contract, hash{' '}
                <span className="font-mono">
                  {shorten(hashResult.hash, 8, 8)}
                </span>
                .
              </>
            )}
            {hashResult &&
              !hashResult.ok &&
              hashResult.reason === 'notWasm' && (
                <span role="alert">
                  #19 NotWasmExploit. {notWasmGuide?.meaning}{' '}
                  {notWasmGuide?.fix}
                </span>
              )}
            {hashResult &&
              !hashResult.ok &&
              hashResult.reason === 'missing' && (
                <span role="alert">
                  No contract found at this address on testnet.
                </span>
              )}
            {hashResult &&
              !hashResult.ok &&
              hashResult.reason === 'invalid' && (
                <span role="alert">That is not a valid contract address.</span>
              )}
          </div>
        </div>
        <div>
          <label htmlFor="h-salt" className="mb-2 block text-sm text-deep">
            Salt (64 hex characters, random by default)
          </label>
          <div className="flex gap-3">
            <input
              id="h-salt"
              value={salt}
              onChange={(e) => setSalt(e.target.value.trim())}
              autoComplete="off"
              spellCheck={false}
              className={field}
            />
            <Button
              variant="light"
              className="h-14 ring-1 ring-abyss/15"
              onClick={() => setSalt(randomSalt())}
            >
              Random
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={commitBlock !== null || commitAction.busy || preparing}
            onClick={() => void commit()}
          >
            Commit
          </Button>
          <span className="text-sm text-deep">
            {commitBlock ??
              'Publishes the commitment on chain. You can claim one ledger later.'}
          </span>
        </div>
        {commitNote && <p className="text-sm text-abyss">{commitNote}</p>}
        <ActionStatus
          state={commitAction.state}
          success="Committed. Wait one ledger, then claim below."
        />
      </div>

      <h3 className="mt-8 mb-3 text-2xl tracking-[-0.02em] text-abyss">
        Your commits
      </h3>
      <p className="mb-4 text-sm text-deep">
        The salt is needed to claim, so each commit is kept in this browser
        under the decoy: namespace in localStorage. Clearing site data loses it.
        It is a commitment salt, not a key.
      </p>
      {commits.length === 0 ? (
        <p>No commits saved in this browser yet.</p>
      ) : (
        <ul className="grid gap-3">
          {commits.map((c) => (
            <CommitRow
              key={c.commitment}
              commit={c}
              claim={claimAction}
              armed={armed}
              onForget={() => setCommits(removeCommit(c.commitment))}
            />
          ))}
        </ul>
      )}
      <ActionStatus
        state={claimAction.state}
        onConfirm={() => void claimAction.confirm()}
        onCancel={claimAction.reset}
        confirmLabel="Send the claim"
        simulatedNote="Sending will run your exploit on the decoy, pay the bounty and freeze the fleet."
        success="Bounty paid and fleet frozen."
      />
    </Card>
  )
}

export default function HuntFlow() {
  return (
    <section aria-labelledby="flow-title">
      <SectionTitle>
        <span id="flow-title">Hunt from the browser</span>
      </SectionTitle>
      <WalletScope>
        <Flow />
      </WalletScope>
    </section>
  )
}
