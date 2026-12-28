import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Keypair } from '@stellar/stellar-sdk'
import type { FlowState, StepId } from '@/lib/zk/flow'
import type { Stage } from '@/lib/zk/worker-api'
import { useZk } from '@/hooks/queries'
import {
  clearFlow,
  currentStep,
  initialFlow,
  loadFlow,
  reduceFlow,
  saveFlow,
  stepDone,
} from '@/lib/zk/flow'
import { ASSETS, REFERENCE_EXPLOIT_SHA256 } from '@/lib/zk/assets'
import { fromBase64, toBase64, toHex } from '@/lib/zk/bytes'
import { randomField } from '@/lib/zk/note'
import { MAX_WASM_BYTES, freshBuild, isWasm, wasmHashOf } from '@/lib/zk/wasm'
import { nativeBalance } from '@/lib/zk/browser'
import * as relayer from '@/lib/zk/relayer'
import {
  RelayerError,
  fetchAllLeaves,
  isRetryable,
  waitForTx,
} from '@/lib/zk/relayer'
import { claimerState, rootLedger } from '@/lib/zk/chain'
import { proverClient } from '@/lib/zk/worker-client'

/** Wasm bigger than this is not kept in sessionStorage and must be attached again after a reload. */
const KEEP_BYTES = 64 * 1024

export interface Progress {
  stage: Stage | 'idle'
  done?: number
  total?: number
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong'

export function useClaim() {
  const zk = useZk()
  const qc = useQueryClient()
  const [flow, setFlow] = useState<FlowState>(initialFlow)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState<StepId | null>(null)
  const [errors, setErrors] = useState<Partial<Record<StepId, string>>>({})
  const [progress, setProgress] = useState<Progress>({ stage: 'idle' })
  const [persisted, setPersisted] = useState(true)
  const [relayerOff, setRelayerOff] = useState(false)
  const [selfTest, setSelfTest] = useState<string | null>(null)
  const wasm = useRef<Uint8Array | null>(null)

  useEffect(() => {
    const f = loadFlow(window.sessionStorage)
    if (f.exploit?.wasmB64) wasm.current = fromBase64(f.exploit.wasmB64)
    setFlow(f)
    setLoaded(true)
  }, [])

  useEffect(() => {
    if (loaded) setPersisted(saveFlow(window.sessionStorage, flow))
  }, [flow, loaded])

  const update = useCallback(
    (patch: Partial<Omit<FlowState, 'v'>>) =>
      setFlow((f) => reduceFlow(f, patch)),
    [],
  )

  const view = zk.data.view
  const live = zk.data.source === 'live'
  const frozen = view.status.state === 'Frozen'
  const fleetBlock = flow.claim
    ? null
    : !zk.isFetchedAfterMount
      ? 'Checking the fleet state...'
      : !live
        ? 'The live API is not answering, so the claim cannot be relayed right now.'
        : frozen
          ? 'The fleet is frozen: someone already claimed. There is nothing left to hunt until a new decoy is armed.'
          : null

  const fail = (id: StepId, e: unknown) => {
    if (e instanceof RelayerError && e.code === 'NOT_ENABLED')
      setRelayerOff(true)
    setErrors((x) => ({ ...x, [id]: message(e) }))
  }

  /** Runs one step with busy and error handling; retries the relayer's "busy" answers. */
  const run = useCallback(
    async <T>(id: StepId, fn: () => Promise<T>): Promise<T> => {
      setBusy(id)
      setErrors((x) => ({ ...x, [id]: undefined }))
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            return await fn()
          } catch (e) {
            if (attempt >= 2 || !isRetryable(e)) throw e
            await sleep(3_000)
          }
        }
      } catch (e) {
        fail(id, e)
        throw e
      } finally {
        setBusy(null)
        setProgress({ stage: 'idle' })
      }
    },
    [],
  )

  const settle = async (r: { status: string; txHash: string | null }) => {
    if (r.status === 'PENDING' && r.txHash) {
      const s = await waitForTx(r.txHash)
      if (s === 'FAILED') throw new Error('The transaction failed on chain.')
      if (s === 'TIMEOUT')
        throw new Error(
          'Still pending after 90 seconds. Run the step again, it is safe to repeat.',
        )
    }
  }

  // --- 1. exploit
  const setExploit = useCallback(
    async (bytes: Uint8Array, origin: 'upload' | 'fresh', name: string) => {
      if (!isWasm(bytes)) throw new Error('That is not a WebAssembly module.')
      if (bytes.length > MAX_WASM_BYTES)
        throw new Error('The relayer accepts at most 64 KiB of Wasm.')
      wasm.current = bytes
      update({
        exploit: {
          origin,
          name,
          size: bytes.length,
          wasmHash: await wasmHashOf(bytes),
          wasmB64: bytes.length <= KEEP_BYTES ? toBase64(bytes) : null,
        },
      })
    },
    [update],
  )

  const buildFresh = () =>
    run('exploit', async () => {
      const res = await fetch(ASSETS.exploit)
      if (!res.ok) throw new Error('Could not load the reference exploit.')
      const ref = new Uint8Array(await res.arrayBuffer())
      if ((await wasmHashOf(ref)) !== REFERENCE_EXPLOIT_SHA256)
        throw new Error('The reference exploit does not match its pinned hash.')
      await setExploit(
        freshBuild(ref),
        'fresh',
        'reference-exploit (fresh build)',
      )
    })

  const useFile = (file: File) =>
    run('exploit', async () => {
      if (file.size > MAX_WASM_BYTES)
        throw new Error('The relayer accepts at most 64 KiB of Wasm.')
      await setExploit(
        new Uint8Array(await file.arrayBuffer()),
        'upload',
        file.name.slice(0, 120),
      )
    })

  /** After a reload with a large Wasm: attach the same file again. */
  const reattach = (file: File) =>
    run('exploit', async () => {
      const b = new Uint8Array(await file.arrayBuffer())
      if ((await wasmHashOf(b)) !== flow.exploit?.wasmHash)
        throw new Error('That file does not match the Wasm hash of your note.')
      wasm.current = b
      setFlow((f) => ({ ...f }))
    })

  // --- 2. note
  const makeNote = () =>
    run('note', async () => {
      if (!flow.exploit) throw new Error('Choose an exploit first.')
      const nullifier = randomField()
      const secret = randomField()
      setProgress({ stage: 'loading' })
      const leaf = await proverClient().leaf({
        nullifier,
        secret,
        wasmHash: flow.exploit.wasmHash,
      })
      update({ note: { nullifier, secret, leaf } })
    })

  // --- 3. commit: adopt a leaf that is already on chain (a reload after signing)
  useEffect(() => {
    const leaf = flow.note?.leaf
    if (!loaded || !leaf || flow.commit || !live) return
    let off = false
    fetchAllLeaves(view.claimer)
      .then((ls) => {
        const hit = ls.find((l) => l.leaf === leaf)
        if (hit && !off)
          update({ commit: { txHash: hit.txHash, ledger: hit.ledger } })
      })
      .catch(() => undefined)
    return () => {
      off = true
    }
  }, [loaded, live, flow.note?.leaf, flow.commit, view.claimer, update])

  // --- 4 to 7. relayer steps
  const announce = () =>
    run('announce', async () => {
      const r = await relayer.announce(need(flow.exploit).wasmHash)
      await settle(r)
      const a = { txHash: r.txHash, exploit: r.exploit }
      update({ announce: a })
      return a
    })

  const upload = () =>
    run('upload', async () => {
      const b = wasm.current
      if (!b) throw new Error('Attach your exploit file again first (step 1).')
      const r = await relayer.upload(b)
      await settle(r)
      update({ upload: { txHash: r.txHash } })
    })

  const deploy = () =>
    run('deploy', async () => {
      const r = await relayer.deploy(need(flow.exploit).wasmHash)
      await settle(r)
      update({ deploy: { txHash: r.txHash } })
    })

  const fund = (target?: string) =>
    run('fund', async () => {
      const exploit = target ?? need(flow.announce).exploit
      const r = await relayer.fund(exploit)
      await settle({ status: r.status, txHash: r.txHashes[0] ?? null })
      for (const h of r.txHashes.slice(1))
        await settle({ status: 'PENDING', txHash: h })
      if (r.transfers.some((t) => t.status === 'NOT_SENT'))
        throw new Error(
          'One transfer is still settling. Run Fund again to send the rest.',
        )
      update({ fund: { txHashes: r.txHashes } })
    })

  /** Steps 4 to 7 in order, skipping what is done. Stops at the first failure. */
  const relayerSteps = async () => {
    try {
      const a = flow.announce ?? (await announce())
      if (!flow.upload) await upload()
      if (!flow.deploy) await deploy()
      if (!flow.fund) await fund(a.exploit)
    } catch {
      // Each step already showed its own error.
    }
  }

  // --- 8. recipient
  const setRecipient = useCallback(
    async (address: string, secret: string | null) => {
      const bal = await nativeBalance(address)
      update({
        recipient: {
          address,
          secret,
          existedBefore: bal === null ? null : bal !== 'none',
        },
      })
    },
    [update],
  )
  const generateAccount = () => Keypair.random()

  // --- 9. prove
  const prove = () =>
    run('prove', async () => {
      const { note, exploit, recipient } = flow
      if (!note || !exploit || !recipient || !flow.announce)
        throw new Error('Finish the earlier steps first.')
      const claimer = view.claimer
      setProgress({ stage: 'checking' })
      const chain = await claimerState(claimer, exploit.wasmHash)
      if (chain.announcedAt === null)
        throw new Error(
          'The announcement was not found. It expires a day after it was made.',
        )
      if (!chain.latestRoot) throw new Error('The claimer holds no root.')
      const leaves = await fetchAllLeaves(claimer)
      if (leaves.length !== chain.nextIndex)
        throw new Error(
          `The API has ${leaves.length} leaves but the claimer holds ${chain.nextIndex}. The indexer is catching up: try again in a few seconds.`,
        )
      const idx = leaves.findIndex((l) => l.leaf === note.leaf)
      if (idx < 0)
        throw new Error("Your note's leaf is not in the claimer's tree.")
      const cut = leaves.findIndex(
        (l) => l.ledger >= (chain.announcedAt as number),
      )
      const usable = cut < 0 ? leaves.length : cut
      if (usable <= idx)
        throw new Error(
          'Your note was committed in or after the announcement ledger, so it cannot claim with this announcement. Start over with a new exploit.',
        )
      const tip = leaves.at(usable - 1)
      if (!tip) throw new Error('No usable root.')
      const at = await rootLedger(claimer, tip.root)
      if (at === null || at >= chain.announcedAt)
        throw new Error(
          'The newest usable root is not recorded before the announcement (it may have expired).',
        )
      const after = leaves.at(usable)
      if (after) {
        const a = await rootLedger(claimer, after.root)
        if (a !== null && a < chain.announcedAt)
          throw new Error('The API gave wrong ledger data for a leaf.')
      }
      const out = await proverClient().prove(
        {
          leaves: leaves.map(({ index, leaf, root }) => ({
            index,
            leaf,
            root,
          })),
          usable,
          chainLatestRoot: chain.latestRoot,
          tipRoot: tip.root,
          note: {
            nullifier: note.nullifier,
            secret: note.secret,
            wasmHash: exploit.wasmHash,
          },
          recipient: recipient.address,
          tripwire: view.tripwire,
        },
        (stage, done, total) => setProgress({ stage, done, total }),
      )
      update({
        proof: {
          proofB64: toBase64(out.proof),
          publicInputs: toHex(out.publicInputs),
          nullifierHash: out.nullifierHash,
          root: out.root,
          anonymitySet: out.anonymitySet,
          proveMs: out.timings.proveMs,
        },
      })
    })

  const testProver = async () => {
    setSelfTest('Loading the prover...')
    try {
      const r = await proverClient().selftest()
      setSelfTest(
        r.verified
          ? `The prover works here: a ${r.proofBytes.toLocaleString('en-US')} byte proof, made in ${r.timings.proveMs} ms and verified.`
          : 'The prover ran but its proof did not verify.',
      )
    } catch (e) {
      setSelfTest(`The prover failed: ${message(e)}`)
    }
  }

  // --- 10. claim
  const claim = () =>
    run('claim', async () => {
      const { proof, recipient, exploit } = flow
      if (!proof || !recipient || !exploit) throw new Error('Prove first.')
      const r = await relayer.claim({
        proof: fromBase64(proof.proofB64),
        publicInputs: proof.publicInputs,
        recipient: recipient.address,
        wasmHash: exploit.wasmHash,
      })
      await settle(r)
      update({ claim: { txHash: r.txHash, ledger: r.ledger } })
      await qc.invalidateQueries({ queryKey: ['zk'] })
    })

  const startOver = () => {
    clearFlow(window.sessionStorage)
    wasm.current = null
    setFlow(initialFlow)
    setErrors({})
  }

  return {
    flow,
    loaded,
    view,
    live,
    fleetBlock,
    busy,
    errors,
    progress,
    persisted,
    relayerOff,
    selfTest,
    hasWasm: () => wasm.current !== null,
    current: currentStep(flow),
    done: (id: StepId) => stepDone(flow, id),
    update,
    buildFresh,
    useFile,
    reattach,
    makeNote,
    announce,
    upload,
    deploy,
    fund,
    relayerSteps,
    setRecipient,
    generateAccount,
    prove,
    testProver,
    claim,
    startOver,
    clearError: (id: StepId) => setErrors((x) => ({ ...x, [id]: undefined })),
  }
}

function need<T>(v: T | undefined): T {
  if (v === undefined) throw new Error('Finish the earlier steps first.')
  return v
}
