// Messages between the page and the prover worker. Hex strings and plain bytes only.
export interface LeafIn {
  index: number
  leaf: string
  root: string
}

export interface ProveJob {
  /** Every leaf of the claimer, in index order, with the root the API stored after it. */
  leaves: Array<LeafIn>
  /** How many leading leaves were recorded before the announcement. */
  usable: number
  /** The claimer's `latest_root`, read from chain. */
  chainLatestRoot: string
  /** The newest usable root, already checked against `root_ledger`. */
  tipRoot: string
  note: { nullifier: string; secret: string; wasmHash: string }
  recipient: string
  tripwire: string
}

export interface ProveOut {
  proof: Uint8Array
  publicInputs: Uint8Array
  root: string
  nullifierHash: string
  index: number
  anonymitySet: number
  timings: { initMs: number; rootsMs: number; proveMs: number }
}

export interface SelfTestOut {
  proofBytes: number
  verified: boolean
  timings: { initMs: number; proveMs: number }
}

export type Request =
  | {
      id: number
      type: 'leaf'
      nullifier: string
      secret: string
      wasmHash: string
    }
  | { id: number; type: 'prove'; job: ProveJob }
  | { id: number; type: 'selftest' }

export type Stage = 'loading' | 'checking' | 'witness' | 'proving'

export type Response =
  | { id: 0; type: 'ready' }
  | {
      id: number
      type: 'progress'
      stage: Stage
      done?: number
      total?: number
    }
  | { id: number; type: 'result'; value: string | ProveOut | SelfTestOut }
  | { id: number; type: 'error'; message: string }
