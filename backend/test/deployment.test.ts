import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileDeploymentSource } from '../src/lib/deployment.ts';
import { createLogger } from '../src/lib/logger.ts';
import { TRIPWIRE, contractId } from './helpers.ts';

const dir = mkdtempSync(join(tmpdir(), 'decoy-proofs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const log = createLogger('silent');

const proofs = (tripwire: string) => ({
  contracts: { tripwire, decoy: contractId(2), production: [contractId(3)] },
  transactions: [
    { label: 'deploy tripwire', ledger: 700 },
    { label: 'deploy_fleet', ledger: 701 },
  ],
});

describe('FileDeploymentSource', () => {
  test('no env and no file means not deployed', () => {
    const src = new FileDeploymentSource(join(dir, 'missing.json'), undefined, log);
    expect(src.current()).toBeNull();
    expect(src.proofs()).toBeNull();
  });

  test('picks up a proofs file written after startup', () => {
    const path = join(dir, 'late.json');
    const src = new FileDeploymentSource(path, undefined, log);
    expect(src.current()).toBeNull();
    writeFileSync(path, JSON.stringify(proofs(TRIPWIRE)));
    expect(src.current()).toEqual({ tripwireId: TRIPWIRE, deployLedger: 700, source: 'proofs' });
  });

  test('re-reads the file when it changes', () => {
    const path = join(dir, 'redeploy.json');
    writeFileSync(path, JSON.stringify(proofs(TRIPWIRE)));
    const src = new FileDeploymentSource(path, undefined, log);
    expect(src.current()?.tripwireId).toBe(TRIPWIRE);
    writeFileSync(path, JSON.stringify(proofs(contractId(9))));
    const later = new Date(Date.now() + 5_000);
    utimesSync(path, later, later);
    expect(src.current()?.tripwireId).toBe(contractId(9));
  });

  test('TRIPWIRE_ID wins and takes the deploy ledger only from matching proofs', () => {
    const path = join(dir, 'env.json');
    writeFileSync(path, JSON.stringify(proofs(TRIPWIRE)));
    expect(new FileDeploymentSource(path, TRIPWIRE, log).current()).toEqual({
      tripwireId: TRIPWIRE,
      deployLedger: 700,
      source: 'env',
    });
    expect(new FileDeploymentSource(path, contractId(5), log).current()).toEqual({
      tripwireId: contractId(5),
      deployLedger: null,
      source: 'env',
    });
  });

  test('invalid JSON or shape is treated as not deployed', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{ nope');
    expect(new FileDeploymentSource(bad, undefined, log).current()).toBeNull();
    const wrong = join(dir, 'wrong.json');
    writeFileSync(wrong, JSON.stringify({ contracts: { tripwire: 'GNOTACONTRACT' } }));
    const src = new FileDeploymentSource(wrong, undefined, log);
    expect(src.current()).toBeNull();
    expect(src.proofs()).toEqual({ contracts: { tripwire: 'GNOTACONTRACT' } });
  });
});
