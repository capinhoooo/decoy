import { rpc } from '@stellar/stellar-sdk';
import { PublicError } from '../errors.ts';

export interface RetryOptions {
  retries: number;
  baseMs: number;
  maxMs: number;
}

const DEFAULT_RETRY: RetryOptions = { retries: 3, baseMs: 250, maxMs: 4_000 };

/** A JSON-RPC error object as thrown by the SDK ({ code, message }), not an Error. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

/** Normalizes whatever the SDK threw into an Error. */
export function asError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const e = err as { code: unknown; message: unknown };
    return new RpcError(Number(e.code), String(e.message));
  }
  return new Error(String(err));
}

/**
 * Transport failures, 429 and 5xx are worth retrying. JSON-RPC errors (bad
 * params, unknown entries) are deterministic and are not.
 */
export function isRetryable(err: unknown): boolean {
  // Raised on purpose (a spent request budget); a retry would only raise it again.
  if (err instanceof PublicError) return false;
  // Overload is reported as a JSON-RPC error ("preflight queue full; retry later"), yet it is transient.
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof message === 'string' && /retry later|queue full|try again/i.test(message)) return true;
  if (err instanceof RpcError) return false;
  if (err && typeof err === 'object' && !(err instanceof Error) && 'code' in err) return false;
  const status = (err as { response?: { status?: number } })?.response?.status;
  if (typeof status === 'number') return status === 429 || status >= 500;
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: Partial<RetryOptions> = {},
  retryable: (err: unknown) => boolean = isRetryable,
): Promise<T> {
  const o = { ...DEFAULT_RETRY, ...opts };
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= o.retries || !retryable(err)) throw asError(err);
      await sleep(Math.random() * Math.min(o.maxMs, o.baseMs * 2 ** attempt));
    }
  }
}

export function createRpcServer(url: string, allowHttp: boolean): rpc.Server {
  return new rpc.Server(url, { allowHttp, timeout: 15_000 });
}
