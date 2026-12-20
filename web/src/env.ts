import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'

export const env = createEnv({
  server: {},
  clientPrefix: 'VITE_',
  client: {
    VITE_API_URL: z.string().url().default('http://localhost:3700'),
    VITE_RPC_URL: z
      .string()
      .url()
      .default('https://soroban-testnet.stellar.org'),
  },
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
})
