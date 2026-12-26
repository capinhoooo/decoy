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

function resolveDeployment(parsed: Proofs | null, envTripwire: string | undefined): Deployment | null {
  if (envTripwire) {
    const same = parsed?.contracts.tripwire === envTripwire;
    return {
      tripwireId: envTripwire,
      deployLedger: same && parsed ? deployLedgerOf(parsed) : null,
      source: 'env',
    };
  }
  if (!parsed) return null;
  return {
    tripwireId: parsed.contracts.tripwire,
    deployLedger: deployLedgerOf(parsed),
    source: 'proofs',
  };
}

/** Proofs bundled into the build, for runtimes without a filesystem (Cloudflare Workers). */
export class StaticDeploymentSource implements DeploymentSource {
  private readonly parsed: Proofs | null;

  constructor(
    private readonly raw: Record<string, unknown>,
    private readonly envTripwire: string | undefined,
    log: Logger,
  ) {
    const r = proofsSchema.safeParse(raw);
    this.parsed = r.success ? r.data : null;
    if (!r.success) log.warn(`bundled proofs have an unexpected shape: ${r.error.issues[0]?.message}`);
  }

  current(): Deployment | null {
    return resolveDeployment(this.parsed, this.envTripwire);
  }

  proofs(): Record<string, unknown> | null {
    return this.raw;
  }
}

/**
 * TRIPWIRE_ID wins; otherwise the proofs file. The file is re-read when its
 * mtime changes, so a deploy that runs after the API started is picked up.
 */
export class FileDeploymentSource implements DeploymentSource {
  private cached: { mtimeMs: number; raw: Record<string, unknown> | null; parsed: Proofs | null } =
    { mtimeMs: -1, raw: null, parsed: null };
  private lastWarning = '';

  constructor(
    private readonly path: string,
    private readonly envTripwire: string | undefined,
    private readonly log: Logger,
  ) {}

  private load() {
    let mtimeMs: number;
    try {
      mtimeMs = statSync(this.path).mtimeMs;
    } catch {
      this.cached = { mtimeMs: -1, raw: null, parsed: null };
      return this.cached;
    }
    if (mtimeMs === this.cached.mtimeMs) return this.cached;
    let raw: Record<string, unknown> | null = null;
    let parsed: Proofs | null = null;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, unknown>;
      const r = proofsSchema.safeParse(raw);
      if (r.success) parsed = r.data;
      else this.warnOnce(`proofs file has an unexpected shape: ${r.error.issues[0]?.message}`);
    } catch (err) {
      this.warnOnce(`proofs file is not valid JSON: ${(err as Error).message}`);
    }
    this.cached = { mtimeMs, raw, parsed };
    if (parsed) {
      this.log.info({ tripwire: parsed.contracts.tripwire, path: this.path }, 'loaded proofs');
    }
    return this.cached;
  }

  private warnOnce(msg: string) {
    if (msg === this.lastWarning) return;
    this.lastWarning = msg;
    this.log.warn({ path: this.path }, msg);
  }

  current(): Deployment | null {
    return resolveDeployment(this.load().parsed, this.envTripwire);
  }

  proofs(): Record<string, unknown> | null {
    return this.load().raw;
  }
}
