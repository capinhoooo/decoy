import { defineConfig, loadEnv } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import viteTsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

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
    "script-src 'self' 'unsafe-inline'",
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

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const headers: Record<string, string> = {
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  }
  // Production only: the dev server needs its own inline and websocket HMR.
  if (command === 'build') {
    headers['Content-Security-Policy'] = csp(env)
    headers['Strict-Transport-Security'] =
      'max-age=31536000; includeSubDomains'
  }
  return {
    plugins: [
      viteTsConfigPaths({ projects: ['./tsconfig.json'] }),
      tailwindcss(),
      // Order per the TanStack Start hosting guide: start, then nitro, then react.
      tanstackStart(),
      nitro({ routeRules: { '/**': { headers } } }),
      viteReact(),
    ],
  }
})
