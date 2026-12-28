import { API_URL, BASE_URL } from './env'

const READY_MS = Number(process.env.E2E_READY_TIMEOUT_MS ?? 180_000)

async function json(path: string): Promise<unknown> {
  const res = await fetch(new URL(path, API_URL), {
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

async function until(
  what: string,
  probe: () => Promise<boolean>,
  ms: number,
): Promise<boolean> {
  const end = Date.now() + ms
  let last = ''
  while (Date.now() < end) {
    try {
      if (await probe()) return true
    } catch (e) {
      last = e instanceof Error ? e.message : String(e)
    }
    await new Promise((r) => setTimeout(r, 3_000))
  }
  console.warn(`e2e: ${what} not ready after ${ms} ms ${last}`)
  return false
}

const hasKey = (v: unknown, k: string): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && k in v

export default async function globalSetup() {
  console.log(`e2e: web ${BASE_URL}, api ${API_URL}`)

  const web = await until(
    'the web app',
    async () =>
      (await fetch(BASE_URL, { signal: AbortSignal.timeout(15_000) })).ok,
    READY_MS,
  )
  if (!web) throw new Error(`The web app at ${BASE_URL} did not answer`)

  const api = await until(
    'the API',
    async () => {
      const s = await json('/v1/status')
      return hasKey(s, 'deployed') && s.deployed === true
    },
    READY_MS,
  )
  if (!api)
    throw new Error(
      `The API at ${API_URL} has no deployed tripwire at /v1/status`,
    )

  // A fresh stack indexes events in the background. Wait for a stable count so pages
  // and direct reads agree; an empty feed is legal, so a timeout only warns.
  let previous = -1
  await until(
    'the events indexer',
    async () => {
      const e = await json('/v1/events?limit=50')
      const count =
        hasKey(e, 'events') && Array.isArray(e.events) ? e.events.length : 0
      const stable = count > 0 && count === previous
      previous = count
      return stable
    },
    Math.min(READY_MS, 120_000),
  )
}
