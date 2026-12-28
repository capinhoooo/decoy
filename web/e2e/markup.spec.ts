import { API_ORIGIN, BASE_ORIGIN } from './env'
import { expect, test, visit } from './fixtures'
import { routes } from './routes'

const EXPLORER_PATH =
  /^\/explorer\/testnet\/(tx\/[0-9a-f]{64}|contract\/C[A-Z2-7]{55}|account\/G[A-Z2-7]{55})$/
// /zk/claim is linked from /zk and /proofs but is not in the header nav.
const internal = new Set<string>([...routes.map((r) => r.path), '/zk/claim'])
// Off-site hosts the pages may link to besides the explorer.
const externalHosts = new Set(['varialwallet.com'])
// Origins a page may call: itself, the API, Soroban RPC, Horizon and the wallet icon host.
const allowedOrigins = new Set([
  BASE_ORIGIN,
  API_ORIGIN,
  'https://soroban-testnet.stellar.org',
  'https://horizon-testnet.stellar.org',
  'https://stellar.creit.tech',
])

for (const route of routes) {
  test(`${route.path === '/zk' ? '@zk ' : ''}${route.path}: markup is safe, links are well formed, only known origins are called`, async ({
    page,
    context,
    watch,
  }) => {
    await visit(page, route.path)
    await page.waitForLoadState('networkidle')

    // XSS sinks: inline handlers, script-ish URLs, foreign scripts, frames.
    const sinks = await page.evaluate(() => {
      const issues: Array<string> = []
      const urlAttrs = [
        'href',
        'src',
        'srcdoc',
        'action',
        'formaction',
        'xlink:href',
      ]
      for (const el of document.querySelectorAll('*')) {
        for (const attr of Array.from(el.attributes)) {
          if (/^on/i.test(attr.name))
            issues.push(`${el.tagName} has ${attr.name}`)
          if (
            urlAttrs.includes(attr.name) &&
            /^\s*(javascript|data|vbscript):/i.test(attr.value)
          ) {
            issues.push(`${el.tagName} ${attr.name}=${attr.value.slice(0, 30)}`)
          }
        }
      }
      for (const s of document.querySelectorAll<HTMLScriptElement>(
        'script[src]',
      )) {
        if (new URL(s.src).origin !== location.origin)
          issues.push(`foreign script ${s.src}`)
      }
      for (const f of document.querySelectorAll('iframe, object, embed'))
        issues.push(`${f.tagName} present`)
      return issues
    })
    expect(
      sinks,
      'inline handlers, script URLs, foreign scripts or frames',
    ).toEqual([])

    // Links: internal ones go to a known route, external ones are https with noopener noreferrer.
    const links = await page.locator('a[href]').evaluateAll((as) =>
      as.map((a) => ({
        href: a.getAttribute('href') ?? '',
        target: a.getAttribute('target'),
        rel: a.getAttribute('rel') ?? '',
        text: a.textContent.trim().slice(0, 40),
      })),
    )
    expect(links.length).toBeGreaterThan(5)
    const bad: Array<string> = []
    for (const l of links) {
      if (l.href.startsWith('/')) {
        if (!internal.has(l.href))
          bad.push(`unknown internal link ${l.href} "${l.text}"`)
        continue
      }
      let url: URL
      try {
        url = new URL(l.href)
      } catch {
        bad.push(`unparseable href ${l.href}`)
        continue
      }
      if (url.protocol !== 'https:') bad.push(`non-https link ${l.href}`)
      if (url.hostname === 'stellar.expert') {
        if (!EXPLORER_PATH.test(url.pathname) || url.search || url.hash)
          bad.push(`malformed explorer link ${l.href}`)
      } else if (!externalHosts.has(url.hostname)) {
        bad.push(`unexpected host ${url.hostname} in ${l.href}`)
      }
      if (l.target !== '_blank')
        bad.push(`external link without target=_blank ${l.href}`)
      if (!/\bnoopener\b/.test(l.rel) || !/\bnoreferrer\b/.test(l.rel)) {
        bad.push(`external link without noopener noreferrer ${l.href}`)
      }
    }
    expect(bad).toEqual([])

    expect([...watch.origins].filter((o) => !allowedOrigins.has(o))).toEqual([])

    // No cookies, and nothing key-shaped in web storage (secret seeds are S plus 55 base32).
    expect(await context.cookies()).toEqual([])
    const stored = await page.evaluate(() => {
      const all: Array<string> = []
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i) ?? ''
          all.push(`${k}=${store.getItem(k) ?? ''}`)
        }
      }
      return all
    })
    expect(stored.filter((s) => /\bS[A-Z2-7]{55}\b/.test(s))).toEqual([])
  })
}
