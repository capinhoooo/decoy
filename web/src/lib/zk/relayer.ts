// Client for the relayer and the ZK read routes of the Decoy API (backend/README.md, "ZK relayer").
import { z } from 'zod'
import { env } from '@/env'
import { isHex64, toBase64 } from '@/lib/zk/bytes'
import { parseNullifierResponse } from '@/lib/zk'

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const contractId = z.string().regex(/^C[A-Z2-7]{55}$/)
const relayStatus = z.enum(['SUCCESS', 'PENDING', 'ALREADY_DONE'])
const txHash = hex64.nullable()
const ledger = z.number().int().nonnegative().nullable()

const announceRes = z.object({
  status: relayStatus,
  txHash,
  ledger,
  exploit: contractId,
})
const uploadRes = z.object({
  status: relayStatus,
  txHash,
  ledger,
  wasmHash: hex64,
})
const claimRes = z.object({
  status: relayStatus,
  txHash: hex64,
  ledger,
  envelopeBytes: z.number().int().nonnegative(),
})
const fundRes = z.object({
  status: relayStatus,
  exploit: contractId,
  txHashes: z.array(hex64),
  transfers: z.array(
    z.object({
      status: z.enum(['SUCCESS', 'PENDING', 'ALREADY_DONE', 'NOT_SENT']),
      txHash,
    }),
  ),
})
const txRes = z.object({
  txHash: hex64,
  status: z.enum(['SUCCESS', 'FAILED', 'NOT_FOUND']),
  ledger,
})

export type RelayStatus = z.infer<typeof relayStatus>
export type Announced = z.infer<typeof announceRes>
export type Uploaded = z.infer<typeof uploadRes>
export type Claimed = z.infer<typeof claimRes>
export type Funded = z.infer<typeof fundRes>

export class RelayerError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
  }
}

const byCode: Record<string, string> = {
  NOT_ENABLED:
    'The relayer is switched off on this deployment, so anonymous claims cannot be relayed here.',
  DAILY_CAP_REACHED:
    'The relayer reached its daily limit. Try again after 00:00 UTC.',
  RELAYER_BUSY: 'The relayer is busy. Try again in a few seconds.',
  RPC_BUSY: 'Stellar RPC is busy. Try again in a few seconds.',
  RPC_BUDGET: 'That request was too heavy for one call. Run the step again.',
  RELAYER_UNAVAILABLE: 'The relayer account is unavailable right now.',
  RELAY_REFUSED:
    'The relayer refused: the call asks for a signature it never gives.',
  FEE_TOO_HIGH: 'The fee is above the relayer cap, so it did not send.',
  FLEET_NOT_ARMED: 'The fleet is frozen. There is nothing left to claim.',
  NOT_FIRST_COMMIT:
    'Another hunter committed to this Wasm hash first. Build a different exploit.',
  DECOY_EMPTY: 'The decoy holds no reserves, so there is nothing to fund with.',
  ZK_NOT_ANNOUNCED:
    'The Wasm hash is not announced yet, or the announcement expired after a day.',
  WASM_NOT_UPLOADED: 'The exploit Wasm is not uploaded yet.',
  ZK_NO_USABLE_ROOT:
    'No usable root yet. Commit your note, wait at least one ledger, then announce.',
  ZK_ROOT_TOO_NEW:
    'The newest root was recorded at or after the announcement. Only notes committed before the announcement can claim, so commit first, let a ledger pass, then announce.',
  ZK_NULLIFIER_USED: 'This note has already claimed.',
  ZK_PROOF_REJECTED: 'The verifier rejected the proof.',
  ZK_UNKNOWN_ROOT:
    'The proof uses a root the claimer no longer holds. It expires a day after it was recorded.',
  ZK_RECIPIENT_MISMATCH: 'The proof was made for another recipient.',
  ZK_EXPLOIT_MISMATCH: 'The proof was made for another Wasm hash.',
  COMMIT_TOO_FRESH:
    'The tripwire commitment is too fresh. Retry in a few ledgers.',
}

const retryable = new Set(['RELAYER_BUSY', 'RPC_BUSY', 'RPC_BUDGET'])
export const isRetryable = (e: unknown) =>
  e instanceof RelayerError && retryable.has(e.code)

function failure(res: Response, body: unknown): RelayerError {
  const b = (typeof body === 'object' && body !== null ? body : {}) as {
    code?: unknown
    message?: unknown
  }
  const code = typeof b.code === 'string' ? b.code : `HTTP_${res.status}`
  const raw = typeof b.message === 'string' ? b.message : `HTTP ${res.status}`
  const message =
    byCode[code] ??
    (res.status === 429
      ? 'Too many requests from this network. Wait a minute and try again.'
      : res.status === 415 || res.status === 400
        ? `The relayer rejected the request: ${raw.slice(0, 160)}`
        : raw.slice(0, 200))
  return new RelayerError(message, res.status, code)
}

async function call<T>(
  path: string,
  init: { body?: unknown },
  schema: z.ZodType<T>,
  timeoutMs: number,
): Promise<T> {
  const url = new URL(path, env.VITE_API_URL)
  let res: Response
  try {
    res = await fetch(url, {
      method: init.body === undefined ? 'GET' : 'POST',
      headers:
        init.body === undefined
          ? { accept: 'application/json' }
          : { accept: 'application/json', 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeoutMs),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
  } catch {
    throw new RelayerError(
      'Could not reach the API. Check your connection and try again.',
      0,
      'OFFLINE',
    )
  }
  const json: unknown = await res.json().catch(() => null)
  // 202 PENDING is a success: the caller polls the transaction.
  if (!res.ok) throw failure(res, json)
  const parsed = schema.safeParse(json)
  if (!parsed.success)
    throw new RelayerError(
      'The API answered in an unexpected shape.',
      res.status,
      'BAD_RESPONSE',
    )
  return parsed.data
}

const need = (hash: string) => {
  if (!isHex64(hash)) throw new Error('wasm hash must be 64 lowercase hex')
  return hash
}

export const announce = (wasmHash: string) =>
  call(
    '/v1/zk/relay/announce',
    { body: { wasmHash: need(wasmHash) } },
    announceRes,
    40_000,
  )

export const upload = (wasm: Uint8Array) =>
  call(
    '/v1/zk/relay/upload',
    { body: { wasm: toBase64(wasm) } },
    uploadRes,
    40_000,
  )

export const deploy = (wasmHash: string) =>
  call(
    '/v1/zk/relay/deploy',
    { body: { wasmHash: need(wasmHash) } },
    announceRes,
    40_000,
  )

export const fund = (exploit: string) => {
  if (!contractId.safeParse(exploit).success)
    throw new Error('exploit must be a C address')
  return call('/v1/zk/relay/fund', { body: { exploit } }, fundRes, 50_000)
}

export const claim = (c: {
  proof: Uint8Array
  publicInputs: string
  recipient: string
  wasmHash: string
}) =>
  call(
    '/v1/zk/relay/claim',
    {
      body: {
        proof: toBase64(c.proof),
        publicInputs: c.publicInputs,
        recipient: c.recipient,
        wasmHash: need(c.wasmHash),
      },
    },
    claimRes,
    50_000,
  )

export const txStatus = (hash: string) => {
  if (!isHex64(hash)) throw new Error('not a transaction hash')
  return call(`/v1/zk/tx/${hash}`, {}, txRes, 10_000)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Polls a hash the relayer just returned; NOT_FOUND counts as pending until the deadline. */
export async function waitForTx(
  hash: string,
  { intervalMs = 2_000, timeoutMs = 90_000 } = {},
): Promise<'SUCCESS' | 'FAILED' | 'TIMEOUT'> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const s = await txStatus(hash).catch((e: unknown) => {
      if (isRetryable(e) || (e instanceof RelayerError && e.status === 429))
        return null
      throw e
    })
    if (s && s.status !== 'NOT_FOUND') return s.status
    await sleep(intervalMs)
  }
  return 'TIMEOUT'
}

const leaf = z.object({
  index: z.number().int().nonnegative(),
  leaf: hex64,
  root: hex64,
  ledger: z.number().int().nonnegative(),
  txHash: hex64,
})
const leavesRes = z.object({
  claimer: contractId,
  leaves: z.array(leaf).max(1000),
  nextIndex: z.number().int().nonnegative(),
})
export type ApiLeaf = z.infer<typeof leaf>

/** Every indexed leaf, in pages. Untrusted: the prover recomputes every root. */
export async function fetchAllLeaves(claimer: string): Promise<Array<ApiLeaf>> {
  const out: Array<ApiLeaf> = []
  for (;;) {
    const page = await call(
      `/v1/zk/leaves?from=${out.length}&limit=1000`,
      {},
      leavesRes,
      15_000,
    )
    if (page.claimer !== claimer)
      throw new RelayerError(
        'The API serves another claimer.',
        200,
        'WRONG_CLAIMER',
      )
    out.push(...page.leaves)
    if (page.nextIndex !== out.length)
      throw new RelayerError(
        "The API's leaf list has a gap.",
        200,
        'BAD_LEAVES',
      )
    if (page.leaves.length < 1000) return out
  }
}

/** Live spent flag; null when the API cannot answer. */
export async function nullifierSpent(hash: string): Promise<boolean | null> {
  if (!isHex64(hash)) return null
  try {
    const url = new URL(`/v1/zk/nullifier/${hash}`, env.VITE_API_URL)
    const res = await fetch(url, { signal: AbortSignal.timeout(9_000) })
    if (!res.ok) return null
    return parseNullifierResponse(await res.json(), hash)?.spent ?? null
  } catch {
    return null
  }
}
