import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import viteTsConfigPaths from 'vite-tsconfig-paths'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'
import { cloudflare } from '@cloudflare/vite-plugin'
import { securityHeaders } from './security-headers'

// DECOY_TARGET=cloudflare builds a Cloudflare Worker (wrangler.jsonc); anything else uses Nitro
// (Docker, Netlify).
const target =
  process.env.DECOY_TARGET === 'cloudflare' ? 'cloudflare' : 'nitro'

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const headers = securityHeaders(env, command === 'build')
  return {
    // bb.js and noir_js ship Wasm and top-level await; they load only in the prover worker.
    optimizeDeps: {
      exclude: [
        '@aztec-foundation/bb.js',
        '@noir-lang/noirc_abi',
        '@noir-lang/acvm_js',
      ],
    },
    worker: {
      format: 'es' as const,
      plugins: () => [viteTsConfigPaths({ projects: ['./tsconfig.json'] })],
    },
    plugins: [
      viteTsConfigPaths({ projects: ['./tsconfig.json'] }),
      tailwindcss(),
      // Order per the TanStack Start hosting guide: cloudflare before start; start, nitro, react.
      ...(target === 'cloudflare'
        ? [cloudflare({ viteEnvironment: { name: 'ssr' } }), tanstackStart()]
        : [
            tanstackStart(),
            nitro({
              routeRules: { '/**': { headers } },
              plugins: [
                fileURLToPath(new URL('./security-plugin.ts', import.meta.url)),
              ],
            }),
          ]),
      viteReact(),
    ],
  }
})
