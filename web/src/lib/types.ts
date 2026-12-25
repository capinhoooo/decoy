export type FleetStatus =
  | { state: 'armed' }
  | {
      state: 'frozen'
      reason: 'claimed' | 'breach'
      by: string
      ledger: number
    }

export interface TripwireConfig {
  tag: string
  frozenHash: string
  bountyToken: string
  bounty: string
  patchDelaySecs: number
  registry: string
  registryName: string
}

export interface PendingPatch {
  hash: string
  version: string
  eta: number
}

export interface TtlReport {
  latestLedger: number
  tripwireInstance: number | null
  tagEntry: number | null
  code: number | null
  codeHash: string | null
  sentinelInstance: number | null
  sentinelCode: number | null
  sentinelCodeHash: string | null
  pools: Array<{ address: string; liveUntilLedgerSeq: number | null }>
  minLedgersLeft: number | null
  missing: Array<string>
}

export interface StatusView {
  deployed: true
  tripwire: string
  source: 'env' | 'proofs'
  latestLedger: number
  status: FleetStatus
  pending: PendingPatch | null
  config: TripwireConfig
  tagHash: string | null
  identical: boolean
  versions: Array<number>
  owner: string | null
  sentinel: string
  ttl: TtlReport
}

export type Executable =
  | { type: 'externalRef'; owner: string; tag: string }
  | { type: 'wasm'; hash: string }
  | { type: 'stellarAsset' }

/** U256 ratio as decimal strings; never convert to Number. */
export interface Ratio {
  num: string
  den: string
}

export interface PoolView {
  address: string
  index: number
  role: 'decoy' | 'production'
  executable: Executable | null
  followsTag: boolean
  resolvedHash: string | null
  version: number | null
  state: { reserveA: string; reserveB: string; totalShares: string } | null
  health: Ratio | null
  checkpoint: Ratio | null
  paused: boolean | null
  breached: boolean | null
  liveUntilLedgerSeq: number | null
  error: string | null
}

export interface FleetView {
  deployed: true
  tripwire: string
  tag: { owner: string; name: string }
  tagHash: string | null
  latestLedger: number
  status: FleetStatus
  sentinel: string
  ttl: TtlReport
  pools: Array<PoolView>
}

export interface NotDeployed {
  deployed: false
  status: string
}

export interface TxProof {
  label: string
  hash: string
  ledger: number
  createdAt: string
  status: 'SUCCESS' | 'FAILED'
}

export interface Refusal {
  label: string
  expected: string
  error: string
  code: number
}

export interface Proofs {
  network: string
  generatedAt: string
  contracts: {
    tripwire: string
    decoy: string
    production: Array<string>
    tokens: Record<string, string>
    registry: string
    previousDecoys: Array<string>
  }
  tag: { owner: string; name: string }
  registryName: string
  wasm: Record<string, string>
  bounty: string
  patchDelaySecs: number
  admin: string
  /** Set by `bun run govern`: the tripwire's owner is this smart account. */
  governance?: {
    account: string
    threshold: number
    signers: Array<string>
    rule?: string
  }
  transactions: Array<TxProof>
  demo: {
    ranAt: string
    hunter: string
    exploit: string
    greedy: string
    claimTx: string
    /** [reserveA, reserveB, totalShares] per pool, before and after the claim. */
    before: Array<Array<string>>
    after: { versions: Array<number>; states: Array<Array<string>> }
    refusals: Array<Refusal>
  }
  lifecycle: {
    ranAt: string
    publishedVersion: string
    patchedHash: string
    newDecoy: string
  }
  breachDrill: {
    tripwire: string
    drainedPool: string
    drainLedger: number
    tripLedger: number
    ledgersToFreeze: number
    keeperIntervalSec: number
    note: string
  }
  standaloneKeeperDrill: {
    tripwire: string
    drainLedger: number
    tripLedger: number
    ledgersToFreeze: number
    command: string
  }
}

export interface CommitmentView {
  tripwire: string
  commitment: string
  committedAt: number | null
}

export interface ChainEvent {
  id: string
  contract: string
  kind: string
  data: Record<string, unknown>
  ledger: number
  txHash: string
  ts: string
}

export interface Sourced<T> {
  data: T
  /** 'rpc' means the backend was unreachable and the browser read the chain directly. */
  source: 'api' | 'rpc'
}

export interface Alert {
  id: string
  monitorId: string
  severity: string
  eventId: string | null
  ledger: number
  data: Record<string, unknown>
  createdAt: string
}

/** GET /v1/verify: live chain state against the Stellar Registry and this repo's build. */
export interface VerifyCheck {
  id: string
  label: string
  ok: boolean
  expected: string
  actual: string
}

export interface VerifyView {
  tripwire: string
  latestLedger: number
  verified: boolean
  checks: Array<VerifyCheck>
}
