import { StrKey } from '@stellar/stellar-sdk';
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import type { Logger } from './logger.ts';

const contractId = z.string().refine((v) => StrKey.isValidContract(v), 'not a contract id');

/** The subset of proofs/testnet.json (written by scripts/src/deploy.ts) the backend relies on. */
const proofsSchema = z.looseObject({
  contracts: z.looseObject({
    tripwire: contractId,
    decoy: contractId.optional(),
    production: z.array(contractId).optional(),
  }),
  tag: z.looseObject({ owner: contractId, name: z.string() }).optional(),
  transactions: z
    .array(z.looseObject({ label: z.string(), ledger: z.number().int().nonnegative() }))
    .optional(),
});

export type Proofs = z.infer<typeof proofsSchema>;

export interface Deployment {
  tripwireId: string;
  /** Ledger of the tripwire deploy tx, the earliest ledger worth indexing. */
  deployLedger: number | null;
  source: 'env' | 'proofs';
}

export interface DeploymentSource {
  current(): Deployment | null;
  /** Raw proofs file content, or null when absent or invalid. */
  proofs(): Record<string, unknown> | null;
}

function deployLedgerOf(p: Proofs): number | null {
  const txs = p.transactions ?? [];
  const deploy = txs.find((t) => t.label === 'deploy tripwire');
  if (deploy) return deploy.ledger;
  return txs.length ? Math.min(...txs.map((t) => t.ledger)) : null;
}

