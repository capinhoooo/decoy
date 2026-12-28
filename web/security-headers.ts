// Response headers for every page, shared by the Nitro build (vite.config.ts) and the Cloudflare
// Worker entry (cloudflare/server.ts).

const origin = (url: string | undefined) => {
  try {
    return url ? new URL(url).origin : ''
  } catch {
    return ''
  }
}

/**
 * CSP per the Stellar "Securing Web-Based Projects" checklist. Scripts load only
 * from this origin; inline scripts stay allowed for TanStack Start hydration.
 * Wallet icons come from stellar.creit.tech; Albedo signs in its own popup.
 * 'wasm-unsafe-eval' lets the in-browser prover (bb.js, noir_js) compile WebAssembly; it
 * does not allow eval() or new Function().
 */
function csp(env: Partial<Record<string, string>>) {
  const connect = [
    "'self'",
    // Same defaults as src/env.ts.
    origin(env.VITE_API_URL ?? 'http://localhost:3700'),
    origin(env.VITE_RPC_URL ?? 'https://soroban-testnet.stellar.org'),
    'https://soroban-testnet.stellar.org',
    'https://horizon-testnet.stellar.org',
  ].filter(Boolean)
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://stellar.creit.tech",
    "font-src 'self' data:",
    `connect-src ${[...new Set(connect)].join(' ')}`,
    'frame-src https://albedo.link',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** production adds CSP and HSTS; the dev server needs its own inline and websocket HMR. */
export function securityHeaders(
  env: Partial<Record<string, string>>,
  production: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  }
  if (production) {
    headers['Content-Security-Policy'] = csp(env)
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
  }
  return headers
}
