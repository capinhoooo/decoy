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
} from '@/lib/types'
import { localErrorMap } from '@/lib/errors'
import { env } from '@/env'
import { staticProofs } from '@/lib/proofs'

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

