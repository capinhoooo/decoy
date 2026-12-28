import { API_ORIGIN, IS_HTTPS } from './env'
import { expect, test } from './fixtures'
import { routes } from './routes'

const paths = [...routes.map((r) => r.path), '/no-such-page']

function directives(csp: string) {
  const out = new Map<string, Array<string>>()
  for (const part of csp.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/)
    if (name) out.set(name, sources)
  }
  return out
}

for (const path of paths) {
  test(`${path}: response headers`, async ({ request }) => {
    const res = await request.get(path)
    const h = res.headers()

    const csp = directives(h['content-security-policy'] ?? '')
    expect(csp.size, 'a Content-Security-Policy header').toBeGreaterThan(0)
    expect(csp.get('default-src')).toEqual(["'self'"])
    // 'unsafe-inline' stays because TanStack Start hydrates through inline scripts. 'wasm-unsafe-eval'
    // only lets the prover compile WebAssembly; eval() and new Function() stay blocked.
    const script = csp.get('script-src') ?? []
    expect(script).toContain("'self'")
    for (const source of script)
      expect(["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'"]).toContain(
        source,
      )
    expect(script).not.toContain("'unsafe-eval'")
    expect(csp.get('object-src')).toEqual(["'none'"])
    expect(csp.get('base-uri')).toEqual(["'self'"])
    expect(csp.get('form-action')).toEqual(["'self'"])
    expect(csp.get('frame-ancestors')).toEqual(["'none'"])
    const connect = csp.get('connect-src') ?? []
    expect(connect).toContain("'self'")
    expect(connect, 'the API this build talks to').toContain(API_ORIGIN)
    expect(
      connect.filter((s) => s === '*' || s === 'https:' || s === 'http:'),
    ).toEqual([])
    expect([...csp.values()].flat()).not.toContain("'unsafe-eval'")

    expect(h['x-frame-options']).toBe('DENY')
    expect(h['x-content-type-options']).toBe('nosniff')
    expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin')
    if (IS_HTTPS)
      expect(h['strict-transport-security']).toMatch(/max-age=\d{7,}/)
  })
}
