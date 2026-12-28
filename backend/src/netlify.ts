// Netlify entry: one runtime per function instance, built from env on first use.
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Bundled at build time, so the function never has to find the repo's proofs file on disk.
import proofs from '../../proofs/testnet.json' with { type: 'json' };
// Named imports let the bundler drop the rest of zk.json (its transaction XDR).
import { claimerDeployLedger, contracts as zkContracts, costs as zkCosts, zk as zkRun } from '../../proofs/zk.json';
import { loadConfig } from './config.ts';
import { createPrisma } from './lib/prisma.ts';
import { createRuntime } from './runtime.ts';

type Runtime = ReturnType<typeof createRuntime>;
let rt: Runtime | null = null;

export function runtime(): Runtime {
  if (rt) return rt;
  // Netlify Database injects NETLIFY_DB_URL; the config reads DATABASE_URL.
  if (!process.env.DATABASE_URL && process.env.NETLIFY_DB_URL)
    process.env.DATABASE_URL = process.env.NETLIFY_DB_URL;
  if (!process.env.PROOFS_PATH) {
    const path = join(tmpdir(), 'decoy-testnet.json');
    writeFileSync(path, JSON.stringify(proofs));
    process.env.PROOFS_PATH = path;
  }
  const config = loadConfig();
  rt = createRuntime(config, {
    prisma: createPrisma(config.databaseUrl),
    zkProofs: { contracts: zkContracts, claimerDeployLedger, costs: zkCosts, zk: zkRun },
  });
  return rt;
}
