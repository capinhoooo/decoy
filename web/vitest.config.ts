import { defineConfig } from 'vitest/config'
import viteTsConfigPaths from 'vite-tsconfig-paths'

// Tests cover pure modules only, so they skip the TanStack Start and Nitro plugins.
export default defineConfig({
  plugins: [viteTsConfigPaths({ projects: ['./tsconfig.json'] })],
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
})
