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
    // Points a build at another tripwire, such as a rehearsal fleet; unset means proofs/testnet.json.
    VITE_TRIPWIRE_ID: z
      .string()
      .regex(/^C[A-Z2-7]{55}$/)
      .optional(),
  },
  runtimeEnv: import.meta.env,
  emptyStringAsUndefined: true,
})
