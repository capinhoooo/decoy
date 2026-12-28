import { z } from 'zod'
import { webRun } from '@/data/zk-web.slim.json'
import slim from '@/data/zk.slim.json'

// Shapes follow GET /v1/zk and GET /v1/zk/nullifier/:hash.

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const contractId = z.string().regex(/^C[A-Z2-7]{55}$/)
const address = z.string().regex(/^[CG][A-Z2-7]{55}$/)

const zkEvent = z.object({
  id: z.string().max(128),
  kind: z.string().max(64),
  data: z.record(z.string(), z.unknown()),
  ledger: z.number().int().nonnegative(),
  txHash: hex64,
  ts: z.string().max(64),
})

const zkClaim = z.object({
  txHash: hex64,
  nullifierHash: hex64,
  recipient: address,
  wasmHash: hex64,
  ledger: z.number().int().nonnegative(),
  ts: z.string().max(64),
  spent: z.boolean(),
})

const zkStatus = z.object({
  state: z.enum(['Armed', 'Frozen']),
  reason: z.enum(['Claimed', 'Breach']).nullable(),
  by: address.nullable(),
  ledger: z.number().int().nonnegative().nullable(),
})

const zkLimits = z.object({
  claimInstructions: z.number().int().nonnegative().nullable(),
  instructionLimit: z.number().int().positive(),
  envelopeBytes: z.number().int().nonnegative().nullable(),
  feeChargedStroops: z
    .string()
    .regex(/^\d{1,20}$/)
    .nullable(),
})

const zkDeployed = z.object({
  deployed: z.literal(true),
  network: z.string().max(32),
  claimer: contractId,
  tripwire: contractId,
  decoy: contractId.nullable(),
  production: z.array(contractId).max(32),
  status: zkStatus,
  versions: z.array(z.number().int().nonnegative()).max(64),
  tree: z.object({
    depth: z.number().int().positive(),
    nextIndex: z.number().int().nonnegative(),
    latestRoot: hex64.nullable(),
  }),
  events: z.array(zkEvent).max(500),
  claims: z.array(zkClaim).max(500),
  limits: zkLimits,
})

const zkBody = zkDeployed.omit({ deployed: true })
const zkNotDeployed = z.object({ deployed: z.literal(false) })

const nullifierResponse = z.object({ nullifierHash: hex64, spent: z.boolean() })

export type ZkEvent = z.infer<typeof zkEvent>
export type ZkClaim = z.infer<typeof zkClaim>
export type ZkStatus = z.infer<typeof zkStatus>
export type ZkLimits = z.infer<typeof zkLimits>
export type ZkView = z.infer<typeof zkBody>

/** Why the page shows the bundled copy instead of live state. */
export type ZkFallback = 'offline' | 'not-deployed' | 'invalid'

export interface ZkData {
  view: ZkView
  source: 'live' | 'recorded'
  /** Set only when source is recorded and a live read was attempted. */
  reason?: ZkFallback
}

/** Parses a GET /v1/zk body. Anything off-contract is `invalid`, never partially trusted. */
export function parseZk(
  json: unknown,
): { ok: true; view: ZkView } | { ok: false; reason: ZkFallback } {
  const live = zkDeployed.safeParse(json)
  if (live.success) {
    return { ok: true, view: zkBody.parse(live.data) }
  }
  if (zkNotDeployed.safeParse(json).success)
    return { ok: false, reason: 'not-deployed' }
  return { ok: false, reason: 'invalid' }
}

export function parseNullifierResponse(json: unknown, asked: string) {
  const r = nullifierResponse.safeParse(json)
  // A reply about another hash is not an answer to this question.
  return r.success && r.data.nullifierHash === asked ? r.data : null
}

const NULLIFIER = /^[0-9a-f]{64}$/

/** Same rule as the API: 64 hex characters. Case is folded because the API wants lowercase. */
export function parseNullifierInput(
  raw: string,
): { ok: true; hash: string } | { ok: false; error: string } {
  const v = raw.trim().toLowerCase()
  if (!v) return { ok: false, error: 'Paste a nullifier hash first.' }
  if (!NULLIFIER.test(v))
    return {
      ok: false,
      error: 'A nullifier hash is exactly 64 hex characters (0 to 9, a to f).',
    }
  return { ok: true, hash: v }
}

// Bundled copy of proofs/zk.json, built by scripts/slim-proofs.ts without XDR.
interface Recorded {
  generatedAt: string
  contracts: {
    tripwire: string
    decoy: string
    production: Array<string>
    claimer: string
    exploit: string
  }
  claimerDeployLedger: number
  wasm: Record<string, string> & { exploit_demo: string }
  bounty: string
  zk: {
    claimTx: string
    hunterCommitTx: string
    announceTx: string
    recipient: string
    root: string
    nullifierHash: string
    leafIndex: number
    anonymitySet: number
    proofBytes: number
    claimEnvelopeBytes: number
    proveMs: number
    toolchain: { nargo: string; bb: string; verifier: string }
  }
  costs: Array<ZkCost>
  transactions: Array<ZkTx>
  hunterRuns: Array<{
    tripwire: string
    claimer: string
    recipient: string
    nullifierHash: string
    anonymitySet: number
    claimTx: ZkTx
  }>
}

export interface ZkTx {
  label: string
  hash: string
  ledger: number
  createdAt: string
  status: 'SUCCESS' | 'FAILED'
}

export interface ZkCost {
  label: string
  instructions: number
  writeBytes: number
  feeChargedStroops: string
  hash: string
}

export const recorded = slim as unknown as Recorded

/** Mainnet-style per-transaction size cap, as measured against in docs/zk-anonymous-claims.md. */
export const TX_SIZE_LIMIT = 132_096
export const TREE_DEPTH = 20

const iso = (unixSeconds: string) =>
  new Date(Number(unixSeconds) * 1000).toISOString()

/** The recorded testnet run in the same shape as the live API, so one UI renders both. */
export function recordedView(r: Recorded = recorded): ZkView {
  const claim = r.transactions.find((t) => t.hash === r.zk.claimTx)
  const claimCost = r.costs.find((c) => c.hash === r.zk.claimTx)
  const commits = r.transactions.filter((t) => t.label.startsWith('commit'))
  const announce = r.transactions.find((t) => t.hash === r.zk.announceTx)
  const exploitWasm = r.wasm.exploit_demo

  const events: Array<ZkEvent> = [
    ...commits.map((t, index) => ({
      id: t.hash,
      kind: 'committed',
      data: { index },
      ledger: t.ledger,
      txHash: t.hash,
      ts: iso(t.createdAt),
    })),
    ...(announce
      ? [
          {
            id: announce.hash,
            kind: 'announced',
            data: { wasm_hash: exploitWasm },
            ledger: announce.ledger,
            txHash: announce.hash,
            ts: iso(announce.createdAt),
          },
        ]
      : []),
    ...(claim
      ? [
          {
            id: claim.hash,
            kind: 'anon_claimed',
            data: {
              nullifier_hash: r.zk.nullifierHash,
              recipient: r.zk.recipient,
              wasm_hash: exploitWasm,
            },
            ledger: claim.ledger,
            txHash: claim.hash,
            ts: iso(claim.createdAt),
          },
        ]
      : []),
  ]
  const claims: Array<ZkClaim> = claim
    ? [
        {
          txHash: claim.hash,
          nullifierHash: r.zk.nullifierHash,
          recipient: r.zk.recipient,
          wasmHash: exploitWasm,
          ledger: claim.ledger,
          ts: iso(claim.createdAt),
          spent: true,
        },
      ]
    : []

  return {
    network: 'testnet',
    claimer: r.contracts.claimer,
    tripwire: r.contracts.tripwire,
    decoy: r.contracts.decoy,
    production: r.contracts.production,
    status: {
      state: 'Frozen',
      reason: 'Claimed',
      by: r.contracts.claimer,
      ledger: claim?.ledger ?? null,
    },
    versions: [99, ...r.contracts.production.map(() => 99)],
    tree: {
      depth: TREE_DEPTH,
      nextIndex: r.zk.anonymitySet,
      latestRoot: r.zk.root,
    },
    events,
    claims,
    limits: {
      claimInstructions: claimCost?.instructions ?? null,
      instructionLimit: 400_000_000,
      envelopeBytes: r.zk.claimEnvelopeBytes,
      feeChargedStroops: claimCost?.feeChargedStroops ?? null,
    },
  }
}

/** Live view when the API returned a valid deployed fleet; otherwise the recorded run and why. */
export function selectZk(
  body: { ok: true; json: unknown } | { ok: false; reason: ZkFallback },
): ZkData {
  if (!body.ok)
    return { view: recordedView(), source: 'recorded', reason: body.reason }
  const parsed = parseZk(body.json)
  if (parsed.ok) return { view: parsed.view, source: 'live' }
  return { view: recordedView(), source: 'recorded', reason: parsed.reason }
}

/** Spent flag for a hash from the bundled runs; used only when the API cannot answer. */
export function recordedNullifier(hash: string, r: Recorded = recorded) {
  const known = [
    r.zk.nullifierHash,
    ...r.hunterRuns.map((h) => h.nullifierHash),
    webRun.nullifierHash,
  ]
  return known.includes(hash)
}

export const kindLabel: Record<string, string> = {
  committed: 'Note committed',
  announced: 'Exploit announced',
  anon_claimed: 'Anonymous claim',
}

const pick = (data: Record<string, unknown>, ...keys: Array<string>) => {
  for (const k of keys) {
    const v = data[k]
    if (typeof v === 'string' || typeof v === 'number') return String(v)
  }
  return undefined
}

/** One short line per event. Field names are tolerated in snake or camel case. */
export function eventDetail(e: Pick<ZkEvent, 'kind' | 'data'>): {
  label: string
  value?: string
  type?: 'address' | 'hash'
} {
  const label = kindLabel[e.kind] ?? e.kind
  if (e.kind === 'committed') {
    const index = pick(e.data, 'index')
    return { label, value: index === undefined ? undefined : `Leaf ${index}` }
  }
  if (e.kind === 'announced') {
    return {
      label,
      value: pick(e.data, 'wasm_hash', 'wasmHash'),
      type: 'hash',
    }
  }
  if (e.kind === 'anon_claimed') {
    return { label, value: pick(e.data, 'recipient'), type: 'address' }
  }
  return { label }
}

/** Fraction of a limit used, clamped to 0..1. */
export const used = (value: number, limit: number) =>
  limit > 0 ? Math.min(1, Math.max(0, value / limit)) : 0

export const formatMillions = (n: number) => `${(n / 1_000_000).toFixed(1)}M`

export const formatPercent = (f: number) => `${(f * 100).toFixed(1)}%`
