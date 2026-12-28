import { test as base, expect } from '@playwright/test'
import { API_ORIGIN } from './env'
import { drained, pace } from './pace'
import type { Page } from '@playwright/test'

/** Collects everything a visitor would see break, plus every origin the page talks to. */
export class Watch {
  readonly problems: Array<string> = []
  readonly origins = new Set<string>()
  readonly requests: Array<string> = []
  /** Anything that is not a plain read: POST, PUT and the like. */
  readonly writes: Array<string> = []
  private allowed: Array<RegExp> = []

  constructor(page: Page) {
    page.on('console', (m) => {
      if (m.type() === 'error')
        this.add(`console.error: ${m.text()} (${m.location().url})`)
    })
    page.on('pageerror', (e) => this.add(`pageerror: ${e.message}`))
    page.on('request', (r) => {
      this.requests.push(r.url())
      if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()))
        this.writes.push(`${r.method()} ${r.url()}`)
      this.origins.add(new URL(r.url()).origin)
    })
    page.on('requestfailed', (r) => {
      // Navigations and query cancellations abort in-flight reads; that is not a failure.
      const why = r.failure()?.errorText ?? 'unknown'
      if (!why.includes('ERR_ABORTED'))
        this.add(`request failed: ${why} ${r.url()}`)
    })
    page.on('response', (r) => {
      if (r.status() >= 400) this.add(`HTTP ${r.status()} ${r.url()}`)
    })
  }

  /** Tolerate problems whose text matches, for tests that provoke them on purpose. */
  allow(pattern: RegExp) {
    this.allowed.push(pattern)
  }

  /** For tests that abort the API: the browser logs each blocked call as an error. */
  allowBlockedApi() {
    this.allow(/Failed to load resource/)
    this.allow(new RegExp(`request failed: .*${escape(API_ORIGIN)}`))
  }

  /** A page that is meant to answer 404: Chrome logs the document load as a console error. */
  allowDocument404(path: RegExp) {
    this.allow(new RegExp(`HTTP 404 .*${path.source}`))
    this.allow(
      new RegExp(
        `Failed to load resource: the server responded with a status of 404 .*${path.source}`,
      ),
    )
  }

  requestsTo(pattern: RegExp) {
    return this.requests.filter((u) => pattern.test(u))
  }

  private add(problem: string) {
    if (!this.allowed.some((p) => p.test(problem))) this.problems.push(problem)
  }
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

export const test = base.extend<{ watch: Watch; pacing: void }>({
  pacing: [
    async ({ page }, use) => {
      await drained()
      await page.route(`${API_ORIGIN}/**`, async (route) => {
        if (page.isClosed()) return
        await pace()
        await route.continue().catch(() => undefined)
      })
      await use()
    },
    { auto: true },
  ],
  watch: [
    async ({ page }, use) => {
      const watch = new Watch(page)
      await use(watch)
      const limited = watch.problems.some((p) => p.includes('HTTP 429'))
      expect(
        watch.problems,
        limited
          ? 'the API rate limit answered 429: lower E2E_API_PER_MIN or E2E_WORKERS'
          : 'console errors, page errors and failed requests',
      ).toEqual([])
    },
    { auto: true },
  ],
})

export { expect }

/** Opens a path and checks the HTTP status of the document. */
export async function visit(page: Page, path: string, status = 200) {
  const res = await page.goto(path, { waitUntil: 'domcontentloaded' })
  expect(res, `no response for ${path}`).not.toBeNull()
  expect(res?.status(), `status of ${path}`).toBe(status)
  return res
}

/** Registers the wait before the action, so a fast response is never missed. */
export function apiResponse(page: Page, path: string) {
  return page.waitForResponse(
    (r) => {
      const u = new URL(r.url())
      return (
        u.origin === API_ORIGIN &&
        u.pathname === path &&
        r.request().method() === 'GET'
      )
    },
    { timeout: 45_000 },
  )
}

/** True once React has attached its handlers to the element (SSR markup is inert before). */
export async function hydrated(page: Page, selector: string) {
  await page.waitForFunction((s) => {
    const el = document.querySelector(s)
    return (
      el !== null && Object.keys(el).some((k) => k.startsWith('__reactProps$'))
    )
  }, selector)
}

export const shorten = (v: string, head = 6, tail = 6) =>
  v.length <= head + tail + 1 ? v : `${v.slice(0, head)}…${v.slice(-tail)}`

export const EXPLORER = 'https://stellar.expert/explorer/testnet'
export const txHref = (hash: string) => `${EXPLORER}/tx/${hash}`
export const contractHref = (id: string) => `${EXPLORER}/contract/${id}`
export const accountHref = (id: string) => `${EXPLORER}/account/${id}`
export const addressHref = (id: string) =>
  id.startsWith('C') ? contractHref(id) : accountHref(id)
