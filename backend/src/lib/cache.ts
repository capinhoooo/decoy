// Cloudflare Workers settle a promise only in the request that created it: a load shared with,
// or left running for, another request never settles there. Workers turn this off at startup.
let shareInFlight = true;

export function setInFlightSharing(on: boolean): void {
  shareInFlight = on;
}

// Without sharing, a stale value is served at once and refreshed through this hook, which keeps
// the refresh alive inside the current request (ctx.waitUntil). It returns false outside a request.
let runInBackground: ((p: Promise<unknown>) => boolean) | null = null;

export function setBackgroundRunner(fn: ((p: Promise<unknown>) => boolean) | null): void {
  runInBackground = fn;
}

// A refresh whose request died never clears its marker; after this long another may start.
const REFRESH_MARK_MS = 30_000;

interface Entry<T> {
  at: number;
  value?: T;
  pending?: Promise<T>;
  refreshingAt?: number;
}

/**
 * Short TTL cache for chain reads. Concurrent misses share one in-flight load,
 * so a burst of requests costs one round of RPC calls. Failures are not cached.
 * Within `staleMs` after expiry the old value is served at once while one
 * background load refreshes it, so readers never wait on RPC for a warm key.
 */
export class TtlCache {
  private readonly entries = new Map<string, Entry<unknown>>();

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
    // Keys can come from query strings, so the map must not grow without bound.
    private readonly maxEntries = 1_000,
    private readonly staleMs = 0,
  ) {}

  private put<T>(key: string, e: Entry<T>) {
    this.entries.delete(key);
    this.entries.set(key, e);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  async get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const e = this.entries.get(key) as Entry<T> | undefined;
    const fresh = e && 'value' in e && this.now() - e.at < this.ttlMs;
    if (fresh) return e.value as T;
    if (!shareInFlight) return this.loadHere(key, e, load);
    const usable = e && 'value' in e && this.now() - e.at < this.ttlMs + this.staleMs;
    if (usable) {
      if (!e.pending) this.refresh(key, e, load).catch(() => {});
      return e.value as T;
    }
    if (e?.pending) return e.pending;
    return this.refresh(key, e, load);
  }

  private async refresh<T>(key: string, prev: Entry<T> | undefined, load: () => Promise<T>) {
    const pending = load();
    // Keep the stale value next to the in-flight load so other readers still get it.
    this.put(key, prev && 'value' in prev ? { ...prev, pending } : { at: this.now(), pending });
    try {
      const value = await pending;
      this.put(key, { at: this.now(), value });
      return value;
    } catch (err) {
      const cur = this.entries.get(key) as Entry<T> | undefined;
      // A failed refresh keeps the stale value until its window ends; a failed cold load caches nothing.
      if (cur && 'value' in cur) this.put(key, { at: cur.at, value: cur.value as T });
      else this.entries.delete(key);
      throw err;
    }
  }

  /** Loads in the caller's own request; a stale value still inside its window covers a failure. */
  private async loadHere<T>(key: string, prev: Entry<T> | undefined, load: () => Promise<T>): Promise<T> {
    const stale = prev && 'value' in prev && this.now() - prev.at < this.ttlMs + this.staleMs;
    if (stale && runInBackground) {
      const busy = prev.refreshingAt !== undefined && this.now() - prev.refreshingAt < REFRESH_MARK_MS;
      if (busy) return prev.value as T;
      const marked = { ...prev, refreshingAt: this.now() };
      const refresh = load().then(
        (value) => this.put(key, { at: this.now(), value }),
        () => {
          const cur = this.entries.get(key) as Entry<T> | undefined;
          if (cur === marked) this.put(key, { at: prev.at, value: prev.value as T });
        },
      );
      if (runInBackground(refresh)) {
        this.put(key, marked);
        return prev.value as T;
      }
    }
    try {
      const value = await load();
      this.put(key, { at: this.now(), value });
      return value;
    } catch (err) {
      if (prev && 'value' in prev && this.now() - prev.at < this.ttlMs + this.staleMs) return prev.value as T;
      throw err;
    }
  }

  /** A fresh value, without loading it or touching its eviction order. */
  peek<T>(key: string): T | undefined {
    const e = this.entries.get(key) as Entry<T> | undefined;
    return e && 'value' in e && this.now() - e.at < this.ttlMs ? e.value : undefined;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
