import type {
  ProveJob,
  ProveOut,
  Request,
  Response,
  SelfTestOut,
  Stage,
} from '@/lib/zk/worker-api'

type Pending = {
  resolve: (v: string | ProveOut | SelfTestOut) => void
  reject: (e: Error) => void
  onProgress?: (stage: Stage, done?: number, total?: number) => void
}

/** The prover worker, created on first use so the heavy chunk loads only in this flow. */
class ProverClient {
  private worker = new Worker(new URL('./zk.worker.ts', import.meta.url), {
    type: 'module',
  })
  private pending = new Map<number, Pending>()
  private next = 1
  private ready: Promise<void>
  private markReady: () => void = () => undefined

  constructor() {
    this.ready = new Promise((r) => (this.markReady = r))
    this.worker.onmessage = (e: MessageEvent<Response>) => {
      const m = e.data
      if (m.type === 'ready') return this.markReady()
      const p = this.pending.get(m.id)
      if (!p) return
      if (m.type === 'progress') return p.onProgress?.(m.stage, m.done, m.total)
      this.pending.delete(m.id)
      if (m.type === 'result') p.resolve(m.value)
      else p.reject(new Error(m.message))
    }
    this.worker.onerror = (e) => {
      for (const p of this.pending.values())
        p.reject(new Error(e.message || 'The prover worker crashed'))
      this.pending.clear()
      client = undefined
      this.worker.terminate()
    }
  }

  private send<T extends string | ProveOut | SelfTestOut>(
    req: DistributiveOmit<Request, 'id'>,
    onProgress?: Pending['onProgress'],
  ): Promise<T> {
    const id = this.next++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as Pending['resolve'],
        reject,
        onProgress,
      })
      void this.ready.then(() => this.worker.postMessage({ ...req, id }))
    })
  }

  leaf = (n: { nullifier: string; secret: string; wasmHash: string }) =>
    this.send<string>({ type: 'leaf', ...n })

  prove = (job: ProveJob, onProgress: Pending['onProgress']) =>
    this.send<ProveOut>({ type: 'prove', job }, onProgress)

  selftest = () => this.send<SelfTestOut>({ type: 'selftest' })
}

type DistributiveOmit<T, TKey extends PropertyKey> = T extends unknown
  ? Omit<T, TKey>
  : never

let client: ProverClient | undefined

export function proverClient(): ProverClient {
  client ??= new ProverClient()
  return client
}
