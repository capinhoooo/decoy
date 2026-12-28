import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const contractId = z.string().regex(/^C[A-Z2-7]{55}$/)

const zkFile = z.object({
  contracts: z.object({
    claimer: contractId,
    tripwire: contractId,
    decoy: contractId,
    production: z.array(contractId),
  }),
  zk: z.object({
    claimTx: hex64,
    recipient: z.string().regex(/^G[A-Z2-7]{55}$/),
    nullifierHash: hex64,
  }),
  transactions: z.array(z.object({ label: z.string(), hash: hex64 })),
})

/** The ZK run the website bundles, read from the repo's proofs/zk.json. */
export const recordedZk = zkFile.parse(
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../proofs/zk.json', import.meta.url)),
      'utf8',
    ),
  ),
)

/** The anonymous claim made from the browser, as recorded in proofs/zk-web.json. */
export const recordedWebRun = z
  .object({ webRun: z.object({ nullifierHash: hex64, claimTx: hex64 }) })
  .parse(
    JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../proofs/zk-web.json', import.meta.url)),
        'utf8',
      ),
    ),
  ).webRun

/** The test counts the root README states in "Claims and how to check them", row 5. */
export const readmeTestCounts = (() => {
  const readme = readFileSync(
    fileURLToPath(new URL('../../README.md', import.meta.url)),
    'utf8',
  )
  const row = /\| Tests pass \| `bun run test` \| ([^|]+) \|/.exec(readme)
  if (!row?.[1]) throw new Error('README claim 5 (Tests pass) not found')
  return row[1].trim()
})()
