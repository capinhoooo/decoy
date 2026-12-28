import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Logger } from './logger.ts';

/** Soroban's per-transaction CPU instruction limit on testnet and mainnet. */
export const INSTRUCTION_LIMIT = 400_000_000;

/** The subset of proofs/zk.json (written by scripts/src/zk-rehearsal.ts) the backend reads. */
const zkProofsSchema = z.looseObject({
  contracts: z.looseObject({ claimer: z.string() }),
  claimerDeployLedger: z.number().int().positive().optional(),
  costs: z
    .array(
      z.looseObject({
        label: z.string(),
        instructions: z.number().int().nonnegative().optional(),
        feeChargedStroops: z.string().regex(/^[0-9]+$/).optional(),
      }),
    )
    .optional(),
  zk: z.looseObject({ claimEnvelopeBytes: z.number().int().positive().optional() }).optional(),
});

export interface ZkLimits {
  claimInstructions: number | null;
  instructionLimit: number;
  envelopeBytes: number | null;
  feeChargedStroops: string | null;
}

export interface ZkFacts {
  /** Ledger of the claimer deploy tx, the earliest worth indexing. */
  deployLedger: number | null;
  limits: ZkLimits;
}

export const NO_LIMITS: ZkLimits = {
  claimInstructions: null,
  instructionLimit: INSTRUCTION_LIMIT,
  envelopeBytes: null,
  feeChargedStroops: null,
};

/**
 * Measured costs of the recorded `claim_anon`, only when the file describes this claimer;
 * numbers from another deployment would be wrong, so they read as null.
 */
export function zkFacts(raw: unknown, claimerId: string, log?: Logger): ZkFacts {
  const r = zkProofsSchema.safeParse(raw);
  if (!r.success) {
    if (raw != null) log?.warn(`proofs/zk.json has an unexpected shape: ${r.error.issues[0]?.message}`);
    return { deployLedger: null, limits: NO_LIMITS };
  }
  const p = r.data;
  if (p.contracts.claimer !== claimerId) return { deployLedger: null, limits: NO_LIMITS };
  const claim = p.costs?.find((c) => c.label === 'claim_anon');
  return {
    deployLedger: p.claimerDeployLedger ?? null,
    limits: {
      claimInstructions: claim?.instructions ?? null,
      instructionLimit: INSTRUCTION_LIMIT,
      envelopeBytes: p.zk?.claimEnvelopeBytes ?? null,
      feeChargedStroops: claim?.feeChargedStroops ?? null,
    },
  };
}

/** proofs/zk.json from disk, or null when it is absent or unreadable. */
export function readZkProofs(path: string, log: Logger): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    if (!missing) log.warn({ path, err }, 'proofs/zk.json is unreadable, ZK limits read as null');
    return null;
  }
}
