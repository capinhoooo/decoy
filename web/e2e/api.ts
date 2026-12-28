import { z } from 'zod'
import { API_URL } from './env'
import { pace } from './pace'

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const contractId = z.string().regex(/^C[A-Z2-7]{55}$/)
const address = z.string().regex(/^[CG][A-Z2-7]{55}$/)

const fleetStatus = z.discriminatedUnion('state', [
  z.object({ state: z.literal('armed') }),
  z.object({
    state: z.literal('frozen'),
    reason: z.enum(['claimed', 'breach']),
    by: address,
    ledger: z.number().int(),
  }),
])

export const statusSchema = z.object({
  deployed: z.literal(true),
  tripwire: contractId,
  latestLedger: z.number().int(),
  status: fleetStatus,
  config: z.object({
    bounty: z.string(),
    tag: z.string(),
    registryName: z.string(),
  }),
  tagHash: hex64.nullable(),
  identical: z.boolean(),
  versions: z.array(z.number().int()),
})

export const fleetSchema = z.object({
  deployed: z.literal(true),
  pools: z.array(
    z.object({
      address: contractId,
      index: z.number().int(),
      role: z.enum(['decoy', 'production']),
      version: z.number().int().nullable(),
      paused: z.boolean().nullable(),
      executable: z.object({ type: z.string() }).loose().nullable(),
    }),
  ),
})

export const eventsSchema = z.object({
  events: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      ledger: z.number().int(),
      txHash: hex64,
    }),
  ),
})

export const proofsSchema = z.object({
  network: z.string(),
  bounty: z.string(),
  demo: z.object({ claimTx: hex64 }).loose(),
  contracts: z.object({ tripwire: contractId, decoy: contractId }).loose(),
  transactions: z.array(
    z.object({ label: z.string(), hash: hex64, ledger: z.number().int() }),
  ),
})

export const verifySchema = z.object({
  verified: z.boolean(),
  latestLedger: z.number().int(),
  checks: z.array(
    z.object({ id: z.string(), label: z.string(), ok: z.boolean() }),
  ),
})

export const zkSchema = z.object({
  deployed: z.literal(true),
  network: z.string(),
  claimer: contractId,
  tripwire: contractId,
  decoy: contractId,
  production: z.array(contractId),
  status: z.object({
    state: z.enum(['Armed', 'Frozen']),
    reason: z.enum(['Claimed', 'Breach']).nullable(),
    by: address.nullable(),
    ledger: z.number().int().nullable(),
  }),
  versions: z.array(z.number().int()),
  tree: z.object({
    depth: z.number().int(),
    nextIndex: z.number().int(),
    latestRoot: hex64.nullable(),
  }),
  events: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      ledger: z.number().int(),
      txHash: hex64,
    }),
  ),
  claims: z.array(
    z.object({
      txHash: hex64,
      nullifierHash: hex64,
      recipient: address,
      ledger: z.number().int(),
      spent: z.boolean(),
    }),
  ),
  limits: z
    .object({
      claimInstructions: z.number().nullable(),
      instructionLimit: z.number(),
    })
    .loose(),
})

export const errorsSchema = z.object({
  tripwire: z.record(z.string(), z.string()),
  pool: z.record(z.string(), z.string()),
})

export const alertsSchema = z.object({
  alerts: z.array(
    z.object({
      id: z.string(),
      severity: z.string(),
      ledger: z.number().int(),
    }),
  ),
})

export const commitmentSchema = z.object({
  commitment: hex64,
  committedAt: z.number().nullable(),
})

export const nullifierSchema = z.object({
  nullifierHash: hex64,
  spent: z.boolean(),
})

/** Reads one API route directly and checks its shape. */
export async function getApi<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  await pace()
  const res = await fetch(new URL(path, API_URL), {
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok)
    throw new Error(`GET ${path} answered HTTP ${res.status} at ${API_URL}`)
  return schema.parse(await res.json())
}
