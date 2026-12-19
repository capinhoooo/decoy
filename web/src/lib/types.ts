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

