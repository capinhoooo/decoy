interface Entry<T> {
  at: number;
  value?: T;
  pending?: Promise<T>;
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
