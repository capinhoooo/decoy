import { useQuery } from '@tanstack/react-query'
import type { StepId } from '@/lib/zk/flow'
import type { StepState } from '@/components/zk/claim/StepCard'
import ActionStatus from '@/components/actions/ActionStatus'
import WalletBar, { useWalletBlock } from '@/components/actions/WalletBar'
import WalletScope from '@/components/wallet/WalletScope'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import StepCard, { Note } from '@/components/zk/claim/StepCard'
import RecipientStep from '@/components/zk/claim/RecipientStep'
import { useClaim } from '@/components/zk/claim/useClaim'
import { useContractAction } from '@/hooks/useContractAction'
import { STEPS, unlocked } from '@/lib/zk/flow'
import { noteFile } from '@/lib/zk/note'
import { download, nativeBalance } from '@/lib/zk/browser'
import { nullifierSpent } from '@/lib/zk/relayer'
import { shorten } from '@/lib/explorer'

const file =
  'block w-full rounded-2xl bg-mist p-3 text-sm text-abyss file:mr-4 file:rounded-full file:border-0 file:bg-sky file:px-4 file:py-2 file:text-abyss'

type Claim = ReturnType<typeof useClaim>

function Tx({ hash, done }: { hash: string | null; done?: string }) {
  return hash ? (
    <TxLink hash={hash} />
  ) : (
    <span className="text-sm">
      {done ?? 'Already done, no new transaction.'}
    </span>
  )
}

const stageText: Record<string, string> = {
  loading: 'Loading the prover (about 8 MB, once)...',
  checking: 'Rebuilding the tree and checking it against the chain...',
  witness: 'Building the witness...',
  proving: 'Proving...',
}

function Flow({ c }: { c: Claim }) {
  const { flow, busy, errors, fleetBlock, view } = c
  const walletBlock = useWalletBlock()
  const commitAction = useContractAction({
    requireConfirm: true,
    onSuccess: (hash, ledger) => c.update({ commit: { txHash: hash, ledger } }),
  })

  const state = (id: StepId): StepState =>
    c.done(id)
      ? 'done'
      : busy === id
        ? 'running'
        : errors[id]
          ? 'error'
          : unlocked(flow, id) && !fleetBlock
            ? 'ready'
            : 'locked'
  const off = (id: StepId) => state(id) !== 'ready' && state(id) !== 'error'
  const n = (id: StepId) => STEPS.findIndex((s) => s.id === id) + 1
  const err = (id: StepId) =>
    errors[id] ? <Note tone="error">{errors[id]}</Note> : null

  if (!c.loaded) return <Card>Loading...</Card>
  const needsFile =
    flow.exploit && !flow.exploit.wasmB64 && !c.hasWasm() && !c.done('upload')

  return (
    <>
      {fleetBlock && (
        <Card className="mb-6">
          <p role="alert" className="text-abyss">
            {fleetBlock}
          </p>
        </Card>
      )}
      {c.relayerOff && (
        <Card className="mb-6">
          <p role="alert" className="text-abyss">
            The relayer is off on this deployment. You can still make a note and
            commit it, but announce, upload, deploy and claim need a relayer.
          </p>
        </Card>
      )}
      {!c.persisted && (
        <Card className="mb-6">
          <p role="alert" className="text-abyss">
            This browser would not keep your progress. Do not reload this page,
            and download your note and recipient key as you go.
          </p>
        </Card>
      )}

      <ol className="grid gap-6">
        <StepCard
          n={n('exploit')}
          id="exploit"
          title="Exploit"
          state={state('exploit')}
        >
          <p>
            The Wasm you will deploy. Only its hash goes on chain until the
            announcement, and nothing is uploaded before then.
          </p>
          {flow.exploit ? (
            <dl className="grid gap-1 text-sm">
              <div>
                <dt className="inline text-deep/80">Wasm hash </dt>
                <dd
                  className="inline font-mono break-all"
                  data-testid="wasm-hash"
                >
                  {flow.exploit.wasmHash}
                </dd>
              </div>
              <div>
                <dt className="inline text-deep/80">Source </dt>
                <dd className="inline">
                  {flow.exploit.name},{' '}
                  {flow.exploit.size.toLocaleString('en-US')} bytes
                </dd>
              </div>
            </dl>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-3 rounded-2xl ring-1 ring-abyss/10 p-4">
                <h4 className="text-xl text-abyss">
                  Fresh build of the reference exploit
                </h4>
                <p className="text-sm">
                  Appends 16 random bytes in a custom Wasm section, so its hash
                  has never been on chain. It behaves like the reference.
                </p>
                <div>
                  <Button
                    disabled={Boolean(fleetBlock) || busy !== null}
                    onClick={() => void c.buildFresh().catch(() => undefined)}
                  >
                    Build it
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-3 rounded-2xl ring-1 ring-abyss/10 p-4">
                <h4 className="text-xl text-abyss">Upload your own .wasm</h4>
                <p className="text-sm">
                  Up to 64 KiB. It is hashed here and sent only after you
                  announce.
                </p>
                <label className="text-sm text-deep" htmlFor="exploit-file">
                  Exploit file
                </label>
                <input
                  id="exploit-file"
                  type="file"
                  accept=".wasm,application/wasm"
                  className={file}
                  disabled={Boolean(fleetBlock) || busy !== null}
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    if (f) void c.useFile(f).catch(() => undefined)
                  }}
                />
              </div>
            </div>
          )}
          {needsFile && (
            <div>
              <Note tone="warn">
                This exploit was too large to keep across a reload. Attach the
                same file again.
              </Note>
              <input
                aria-label="Attach the exploit file again"
                type="file"
                accept=".wasm,application/wasm"
                className={file}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void c.reattach(f).catch(() => undefined)
                }}
              />
            </div>
          )}
          {err('exploit')}
        </StepCard>

        <StepCard n={n('note')} id="note" title="Note" state={state('note')}>
          <p>
            Two random numbers, a nullifier and a secret, bound to your Wasm
            hash and hashed with Poseidon2 into a leaf. They are made here and
            never sent anywhere.
          </p>
          {flow.note ? (
            <>
              <p className="text-sm">
                Leaf{' '}
                <span className="font-mono break-all" data-testid="leaf">
                  {flow.note.leaf}
                </span>
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="light"
                  onClick={() =>
                    flow.exploit &&
                    flow.note &&
                    download(
                      'decoy-zk-note.json',
                      noteFile({
                        ...flow.note,
                        wasmHash: flow.exploit.wasmHash,
                      }),
                    )
                  }
                >
                  Download note
                </Button>
                <span className="text-sm">
                  Keep it private. Anyone with it can claim your bounty.
                </span>
              </div>
            </>
          ) : (
            <div>
              <Button
                disabled={off('note')}
                onClick={() => void c.makeNote().catch(() => undefined)}
              >
                {busy === 'note' ? 'Making the note...' : 'Make my note'}
              </Button>
            </div>
          )}
          {err('note')}
        </StepCard>

        <StepCard
          n={n('commit')}
          id="commit"
          title="Commit"
          state={commitAction.busy ? 'running' : state('commit')}
        >
          <p>
            The only step you sign. It adds your leaf to the claimer&apos;s
            tree. The leaf says nothing about you, but the account that sends
            this transaction is public, so use a wallet account you do not mind
            being seen next to the claimer.
          </p>
          {flow.commit ? (
            <p>
              Committed. <Tx hash={flow.commit.txHash} />
            </p>
          ) : (
            <>
              <WalletBar />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  disabled={
                    off('commit') || walletBlock !== null || commitAction.busy
                  }
                  onClick={() =>
                    flow.note &&
                    void commitAction.run('Commit note', {
                      contract: view.claimer,
                      method: 'commit',
                      args: [{ t: 'bytes', v: flow.note.leaf }],
                    })
                  }
                >
                  Commit with my wallet
                </Button>
                <span className="text-sm text-deep">
                  {fleetBlock ??
                    (!flow.note ? 'Make a note first.' : walletBlock) ??
                    'Simulated first. Your wallet asks before anything is sent.'}
                </span>
              </div>
              <ActionStatus
                state={commitAction.state}
                onConfirm={() => void commitAction.confirm()}
                onCancel={commitAction.reset}
                confirmLabel="Sign and send"
                simulatedNote="Sending asks your wallet to sign."
                success="Committed."
              />
            </>
          )}
        </StepCard>

        <li
          aria-label="Relayer steps"
          className="flex flex-col gap-3 rounded-3xl bg-mist/60 p-4"
        >
          <p className="text-sm">
            Steps 4 to 7 are sent by the relayer, which pays the fees. Nothing
            here asks your wallet to sign. The relayer operator can see your IP
            address, so use Tor or a VPN if that matters.
          </p>
          <div>
            <Button
              variant="light"
              disabled={
                !c.done('commit') ||
                Boolean(fleetBlock) ||
                busy !== null ||
                c.done('fund')
              }
              onClick={() => void c.relayerSteps()}
            >
              Run steps 4 to 7
            </Button>
          </div>
        </li>

        <StepCard
          n={n('announce')}
          id="announce"
          title="Announce"
          state={state('announce')}
        >
          <p>
            Records that your hash became public, at least a ledger after your
            commit. The claimer becomes first on the tripwire for this hash.
          </p>
          {flow.announce ? (
            <p className="text-sm">
              <Tx hash={flow.announce.txHash} /> Exploit address{' '}
              <AddressLink value={flow.announce.exploit} />
            </p>
          ) : (
            <div>
              <Button
                disabled={off('announce')}
                onClick={() => void c.announce().catch(() => undefined)}
              >
                Announce
              </Button>
            </div>
          )}
          {err('announce')}
        </StepCard>

        <StepCard
          n={n('upload')}
          id="upload"
          title="Upload"
          state={state('upload')}
        >
          <p>
            Sends your Wasm bytes. Only after the announcement, so the hash is
            never revealed early.
          </p>
          {flow.upload ? (
            <p className="text-sm">
              <Tx hash={flow.upload.txHash} />
            </p>
          ) : (
            <div>
              <Button
                disabled={off('upload')}
                onClick={() => void c.upload().catch(() => undefined)}
              >
                Upload
              </Button>
            </div>
          )}
          {err('upload')}
        </StepCard>

        <StepCard
          n={n('deploy')}
          id="deploy"
          title="Deploy"
          state={state('deploy')}
        >
          <p>
            The claimer deploys your exploit at its fixed address, so no hunter
            account appears as deployer.
          </p>
          {flow.deploy ? (
            <p className="text-sm">
              <Tx hash={flow.deploy.txHash} />
            </p>
          ) : (
            <div>
              <Button
                disabled={off('deploy')}
                onClick={() => void c.deploy().catch(() => undefined)}
              >
                Deploy
              </Button>
            </div>
          )}
          {err('deploy')}
        </StepCard>

        <StepCard n={n('fund')} id="fund" title="Fund" state={state('fund')}>
          <p>
            Testnet convenience: real hunters fund their exploit from unlinked
            capital. Here a testnet faucet sends the reference exploit the
            tokens it deposits.
          </p>
          {flow.fund ? (
            <p className="flex flex-wrap gap-3 text-sm">
              {flow.fund.txHashes.length === 0 && 'Already funded.'}
              {flow.fund.txHashes.map((h) => (
                <TxLink key={h} hash={h} />
              ))}
            </p>
          ) : (
            <div>
              <Button
                disabled={off('fund')}
                onClick={() => void c.fund().catch(() => undefined)}
              >
                Fund from the faucet
              </Button>
            </div>
          )}
          {err('fund')}
        </StepCard>

        <StepCard
          n={n('recipient')}
          id="recipient"
          title="Recipient"
          state={state('recipient')}
        >
          <RecipientStep c={c} disabled={off('recipient')} />
        </StepCard>

        <StepCard
          n={n('prove')}
          id="prove"
          title="Prove"
          state={state('prove')}
        >
          <p>
            Rebuilds the tree from the API&apos;s leaves, checks it against the
            claimer&apos;s root on chain, then proves in a background worker so
            this page stays usable. The note never leaves your browser.
          </p>
          {flow.proof ? (
            <dl className="grid gap-1 text-sm">
              <div>
                <dt className="inline text-deep/80">Proof </dt>
                <dd className="inline" data-testid="proof-size">
                  7,616 bytes
                </dd>
                , made in {flow.proof.proveMs} ms
              </div>
              <div>
                <dt className="inline text-deep/80">Anonymity set </dt>
                <dd className="inline">{flow.proof.anonymitySet} notes</dd>
              </div>
            </dl>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                disabled={off('prove')}
                onClick={() => void c.prove().catch(() => undefined)}
              >
                {busy === 'prove' ? 'Proving...' : 'Prove'}
              </Button>
              <Button
                variant="white"
                className="ring-1 ring-abyss/15"
                disabled={busy !== null}
                onClick={() => void c.testProver()}
              >
                Test the prover
              </Button>
            </div>
          )}
          {busy === 'prove' && c.progress.stage !== 'idle' && (
            <p role="status" className="text-sm">
              {stageText[c.progress.stage]}
              {c.progress.total
                ? ` ${c.progress.done ?? 0} of ${c.progress.total} notes`
                : ''}
            </p>
          )}
          {c.selfTest && (
            <p role="status" data-testid="selftest" className="text-sm">
              {c.selfTest}
            </p>
          )}
          {err('prove')}
        </StepCard>

        <StepCard
          n={n('claim')}
          id="claim"
          title="Claim"
          state={state('claim')}
        >
          <p>
            The relayer submits <span className="font-mono">claim_anon</span>.
            One transaction runs your exploit on the decoy, pays the bounty to
            your recipient and freezes the fleet.
          </p>
          {flow.claim ? (
            <Result c={c} />
          ) : (
            <div>
              <Button
                disabled={off('claim')}
                onClick={() => void c.claim().catch(() => undefined)}
              >
                {busy === 'claim' ? 'Claiming...' : 'Claim through the relayer'}
              </Button>
            </div>
          )}
          {err('claim')}
        </StepCard>
      </ol>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button
          variant="white"
          className="ring-1 ring-abyss/15"
          disabled={busy !== null}
          onClick={() => {
            if (
              !flow.note ||
              flow.claim ||
              window.confirm(
                'Start over? Your note and any generated key in this tab are forgotten.',
              )
            )
              c.startOver()
          }}
        >
          Start over
        </Button>
        <span className="text-sm">
          Progress is kept in this tab only. {shorten(view.claimer)} is the
          claimer.
        </span>
      </div>
    </>
  )
}

function Result({ c }: { c: Claim }) {
  const { flow } = c
  const hash = flow.proof?.nullifierHash ?? ''
  const spent = useQuery({
    queryKey: ['zk-spent', hash],
    queryFn: () => nullifierSpent(hash),
    enabled: hash !== '',
  })
  const addr = flow.recipient?.address ?? ''
  const bal = useQuery({
    queryKey: ['zk-balance', addr],
    queryFn: () => nativeBalance(addr),
    enabled: addr.startsWith('G'),
    // RPC can lag the claim by a ledger: keep asking until the account shows up.
    refetchInterval: (q) => (q.state.data && q.state.data !== 'none' ? false : 5_000),
  })
  const frozen = c.view.status.state === 'Frozen'
  const xlm = bal.data && bal.data !== 'none' ? Number(bal.data) : null
  return (
    <div
      className="flex flex-col gap-2 rounded-2xl bg-mist p-4 text-abyss"
      aria-live="polite"
    >
      <p>Claimed. {flow.claim && <TxLink hash={flow.claim.txHash} />}</p>
      <p>
        Nullifier:{' '}
        {spent.data === true
          ? 'Spent'
          : spent.data === false
            ? 'Not spent yet, the indexer may lag'
            : 'checking...'}
      </p>
      <p>Fleet: {frozen ? 'Frozen' : 'Armed, refreshing...'}</p>
      <p>
        Recipient <AddressLink value={addr} />:{' '}
        {!addr.startsWith('G')
          ? 'a smart account, check its balance in the explorer'
          : xlm !== null
            ? `${xlm.toLocaleString('en-US', { maximumFractionDigits: 2 })} XLM${flow.recipient?.existedBefore === false ? ', to an account that never transacted' : ''}`
            : bal.isPending
              ? 'checking...'
              : 'not visible yet'}
      </p>
    </div>
  )
}

export default function ClaimFlow() {
  // The state lives above WalletScope, which remounts its children once the wallet kit loads.
  const c = useClaim()
  return (
    <WalletScope>
      <Flow c={c} />
    </WalletScope>
  )
}
