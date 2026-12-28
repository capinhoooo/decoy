import type { ErrorMap } from '@/lib/errors'
import type {
  Alert,
  ChainEvent,
  CommitmentView,
  FleetView,
  NotDeployed,
  Proofs,
  Sourced,
  StatusView,
  VerifyView,
} from '@/lib/types'
import type { ZkData } from '@/lib/zk'
import { localErrorMap } from '@/lib/errors'
import { env } from '@/env'
import { staticProofs } from '@/lib/proofs'
import { parseNullifierResponse, recordedNullifier, selectZk } from '@/lib/zk'

const TIMEOUT_MS = 9_000

async function get<T>(
  path: string,
  params?: Record<string, string>,
): Promise<T> {
  const url = new URL(path, env.VITE_API_URL)
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v)
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      message?: string
    } | null
    throw new ApiError(res.status, body?.message ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

// Network failures and timeouts mean the backend is offline; HTTP errors do not.
const isOffline = (e: unknown) => !(e instanceof ApiError)

const isTimeout = (e: unknown) =>
  e instanceof DOMException && e.name === 'TimeoutError'

async function withRpcFallback<T>(
  api: () => Promise<T>,
  rpc: () => Promise<T>,
): Promise<Sourced<T>> {
  try {
    return { data: await api(), source: 'api' }
  } catch (first) {
    // A busy main thread can fire the timeout while the backend is fine, so retry once.
    if (isTimeout(first)) {
      try {
        return { data: await api(), source: 'api' }
      } catch (second) {
        if (!isOffline(second)) throw second
      }
    } else if (!isOffline(first)) {
      throw first
    }
    return { data: await rpc(), source: 'rpc' }
  }
}

function deployed<T extends { deployed: boolean }>(
  v: T | NotDeployed,
): Exclude<T, NotDeployed> {
  if (!v.deployed) throw new ApiError(404, 'No tripwire is deployed')
  return v as Exclude<T, NotDeployed>
}

export const fetchStatus = (): Promise<Sourced<StatusView>> =>
  withRpcFallback(
    async () => deployed(await get<StatusView | NotDeployed>('/v1/status')),
    async () => (await import('@/lib/rpc')).readStatus(),
  )

export const fetchFleet = (): Promise<Sourced<FleetView>> =>
  withRpcFallback(
    async () => deployed(await get<FleetView | NotDeployed>('/v1/fleet')),
    async () => (await import('@/lib/rpc')).readFleet(),
  )

export async function fetchProofs(): Promise<Proofs> {
  try {
    return await get<Proofs>('/v1/proofs')
  } catch (e) {
    if (!isOffline(e)) throw e
    return staticProofs
  }
}

export async function fetchEvents(
  limit = 20,
): Promise<Array<ChainEvent> | null> {
  try {
    const r = await get<{ events: Array<ChainEvent> }>('/v1/events', {
      limit: String(limit),
    })
    return r.events
  } catch (e) {
    if (!isOffline(e)) throw e
    return null
  }
}

export const fetchCommitment = (
  hunter: string,
  exploit: string,
  salt: string,
) =>
  withRpcFallback(
    () => get<CommitmentView>('/v1/commitment', { hunter, exploit, salt }),
    async () =>
      (await import('@/lib/rpc')).readCommitment(hunter, exploit, salt),
  )

export async function fetchAlerts(limit = 20): Promise<Array<Alert> | null> {
  try {
    const r = await get<{ alerts: Array<Alert> }>('/v1/alerts', {
      limit: String(limit),
    })
    return r.alerts
  } catch (e) {
    if (!isOffline(e)) throw e
    return null
  }
}

export async function fetchErrors(): Promise<ErrorMap> {
  try {
    return await get<ErrorMap>('/v1/errors')
  } catch (e) {
    if (!isOffline(e)) throw e
    return localErrorMap
  }
}

const getVerify = async () => {
  const v = await get<VerifyView | NotDeployed>('/v1/verify')
  if ('deployed' in v) throw new ApiError(404, 'No tripwire is deployed')
  return v
}

/** Null when the API is unreachable: the check needs simulation, so `bun run verify` stands in. */
export async function fetchVerify(): Promise<VerifyView | null> {
  try {
    return await getVerify()
  } catch (first) {
    if (!isOffline(first)) throw first
    if (!isTimeout(first)) return null
    try {
      return await getVerify()
    } catch (second) {
      if (!isOffline(second)) throw second
      return null
    }
  }
}

/** Never throws: any failure, HTTP or network, serves the bundled recorded run. */
export async function fetchZk(): Promise<ZkData> {
  try {
    return selectZk({ ok: true, json: await get<unknown>('/v1/zk') })
  } catch {
    return selectZk({ ok: false, reason: 'offline' })
  }
}

export interface NullifierAnswer {
  spent: boolean
  source: 'live' | 'recorded'
}

/** `hash` must already be validated lowercase hex; it is encoded again for the path. */
export async function fetchNullifier(hash: string): Promise<NullifierAnswer> {
  try {
    const json = await get<unknown>(
      `/v1/zk/nullifier/${encodeURIComponent(hash)}`,
    )
    const answer = parseNullifierResponse(json, hash)
    if (answer?.spent) return { spent: true, source: 'live' }
    // The API checks only the current claimer; a note spent on an earlier, recorded claimer stays spent.
    if (recordedNullifier(hash)) return { spent: true, source: 'recorded' }
    if (answer) return { spent: false, source: 'live' }
  } catch (e) {
    if (e instanceof ApiError && e.status === 400)
      throw new Error('The API rejected that hash as malformed.')
  }
  // Only hashes in the bundled runs can be answered offline; anything else stays unknown.
  if (recordedNullifier(hash)) return { spent: true, source: 'recorded' }
  throw new Error(
    'Could not reach the API, so this hash cannot be checked right now.',
  )
}
