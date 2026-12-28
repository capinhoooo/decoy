// Runs bb.js and noir_js off the main thread. Secrets arrive in a message and never leave it.
import initACVM from '@noir-lang/acvm_js'
import initNoirC from '@noir-lang/noirc_abi'
import acvmWasm from '@noir-lang/acvm_js/web/acvm_js_bg.wasm?url'
import noircWasm from '@noir-lang/noirc_abi/web/noirc_abi_wasm_bg.wasm?url'
import type { CompiledCircuit } from '@noir-lang/noir_js'
import type { Bytes32 } from '@/lib/zk/bb'
import type {
  ProveJob,
  ProveOut,
  Request,
  Response,
  SelfTestOut,
  Stage,
} from '@/lib/zk/worker-api'
import circuit from '@/data/anon_claim.json'
import { ASSETS, SRS_SHA256 } from '@/lib/zk/assets'
import { Prover, fromHex, witnessInputs } from '@/lib/zk/bb'
import { sha256Hex, toHex } from '@/lib/zk/bytes'
import { SAMPLE, sampleClaim } from '@/lib/zk/sample'

const post = (r: Response, transfer: Array<Transferable> = []) =>
  (self as unknown as Worker).postMessage(r, transfer)

async function bytes(path: string): Promise<Uint8Array> {
  const res = await fetch(new URL(path, self.location.origin))
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

let proverPromise: Promise<Prover> | undefined

function getProver(): Promise<Prover> {
  proverPromise ??= (async () => {
    const [g1Compressed, g2] = await Promise.all([
      bytes(ASSETS.srsG1),
      bytes(ASSETS.srsG2),
      initACVM({ module_or_path: fetch(acvmWasm) }),
      initNoirC({ module_or_path: fetch(noircWasm) }),
    ])
    if ((await sha256Hex(g1Compressed)) !== SRS_SHA256.g1)
      throw new Error('The SRS file does not match its pinned hash')
    if ((await sha256Hex(g2)) !== SRS_SHA256.g2)
      throw new Error('The G2 point does not match its pinned hash')
    return Prover.create(circuit as unknown as CompiledCircuit, {
      threads: 1,
      wasmPath: ASSETS.bbWasm,
      srs: { g1Compressed, g2 },
    })
  })()
  // A failed init must be retryable.
  proverPromise.catch(() => {
    proverPromise = undefined
  })
  return proverPromise
}

const ms = (t: number) => Math.round(performance.now() - t)

async function prove(
  id: number,
  job: ProveJob,
  progress: (s: Stage, done?: number, total?: number) => void,
): Promise<ProveOut> {
  let t = performance.now()
  progress('loading')
  const p = await getProver()
  const initMs = ms(t)

  const all: Array<Bytes32> = job.leaves.map((l) => fromHex(l.leaf))
  all.forEach((_, i) => {
    if (job.leaves[i]?.index !== i) throw new Error(`leaf ${i} is missing`)
  })
  t = performance.now()
  progress('checking', 0, all.length)
  const roots = (
    await p.hasher.roots(all, (done) => progress('checking', done, all.length))
  ).map(toHex)
  roots.forEach((r, i) => {
    if (r !== job.leaves[i]?.root)
      throw new Error(`The API's root for leaf ${i} is not the recomputed one`)
  })
  if (roots.at(-1) !== job.chainLatestRoot)
    throw new Error(
      "The recomputed tree root is not the claimer's on-chain root",
    )
  const rootsMs = ms(t)

  const note = {
    nullifier: fromHex(job.note.nullifier),
    secret: fromHex(job.note.secret),
    wasmHash: fromHex(job.note.wasmHash),
  }
  const leaf = toHex(
    await p.hasher.leaf(note.nullifier, note.secret, note.wasmHash),
  )
  const index = job.leaves.findIndex((l) => l.leaf === leaf)
  if (index < 0 || index >= job.usable)
    throw new Error("The note's leaf is not in the usable part of the tree")

  progress('witness')
  const usable = all.slice(0, job.usable)
  const w = await witnessInputs(p.hasher, {
    leaves: usable,
    index,
    note,
    recipient: job.recipient,
    tripwire: job.tripwire,
  })
  if (toHex(w.root) !== job.tipRoot)
    throw new Error('The witness root is not the root checked on chain')

  t = performance.now()
  progress('proving')
  const out = await p.prove(w.inputs)
  const proveMs = ms(t)
  if (!(await p.verify(out)))
    throw new Error('The proof failed local verification')
  void id
  return {
    proof: out.proof,
    publicInputs: out.publicInputs,
    root: toHex(w.root),
    nullifierHash: toHex(w.nullifierHash),
    index,
    anonymitySet: job.usable,
    timings: { initMs, rootsMs, proveMs },
  }
}

async function selftest(): Promise<SelfTestOut> {
  let t = performance.now()
  const p = await getProver()
  const initMs = ms(t)
  const { note, leaves } = await sampleClaim(
    p.hasher,
    await bytes(ASSETS.exploit),
  )
  const w = await witnessInputs(p.hasher, {
    leaves,
    index: SAMPLE.hunterIndex,
    note,
    recipient: SAMPLE.recipient,
    tripwire: SAMPLE.tripwire,
  })
  t = performance.now()
  const out = await p.prove(w.inputs)
  const proveMs = ms(t)
  return {
    proofBytes: out.proof.length,
    verified: await p.verify(out),
    timings: { initMs, proveMs },
  }
}

self.onmessage = (e: MessageEvent<Request>) => {
  const req = e.data
  const run = async () => {
    switch (req.type) {
      case 'leaf': {
        const p = await getProver()
        return toHex(
          await p.hasher.leaf(
            fromHex(req.nullifier),
            fromHex(req.secret),
            fromHex(req.wasmHash),
          ),
        )
      }
      case 'prove':
        return prove(req.id, req.job, (stage, done, total) =>
          post({ id: req.id, type: 'progress', stage, done, total }),
        )
      case 'selftest':
        return selftest()
    }
  }
  run().then(
    (value) =>
      post(
        { id: req.id, type: 'result', value },
        typeof value === 'object' && 'proof' in value
          ? [value.proof.buffer, value.publicInputs.buffer]
          : [],
      ),
    (err: unknown) =>
      post({
        id: req.id,
        type: 'error',
        message: err instanceof Error ? err.message : 'The prover failed',
      }),
  )
}

// Module workers can miss messages sent before their imports finish, so the page waits for this.
post({ id: 0, type: 'ready' })
