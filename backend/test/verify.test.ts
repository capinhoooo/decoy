import { describe, expect, test } from 'bun:test';
import type { Executable } from '../src/lib/stellar/soroban.ts';
import type { ContractMeta } from '../src/lib/stellar/wasm-meta.ts';
import {
  sourceHashes,
  sourceGovernance,
  sourceRelease,
  verifyChecks,
  type VerifyInput,
} from '../src/services/verify.ts';
import { DECOY, PROD, TRIPWIRE, contractId } from './helpers.ts';

const h = (c: string) => c.repeat(64);
const SOURCE = { tripwire: h('a'), pool_frozen: h('f'), pool_v1: h('1'), pool_v2: h('2') };
const ref: Executable = { type: 'externalRef', owner: TRIPWIRE, tag: 'decoy-pool' };
const IMAGE = `docker.io/stellar/stellar-cli@sha256:${h('c')}`;
const RELEASE = { image: IMAGE, sha256: h('5'), archive: 'decoy-contracts-555555555555.tar.gz' };
const meta = (pkg: string, over: Record<string, string[]> = {}): ContractMeta =>
  new Map(
    Object.entries({
      bldimg: [IMAGE],
      bldopt: ['--locked', `--package=${pkg}`],
      source_sha256: [h('5')],
      ...over,
    }),
  );

const input = (over: Partial<VerifyInput> = {}): VerifyInput => ({
  tripwire: TRIPWIRE,
  latestLedger: 500,
  status: { state: 'armed' },
  config: {
    tag: 'decoy-pool',
    frozenHash: h('f'),
    bountyToken: contractId(5),
    bounty: '1000000000',
    patchDelaySecs: 120,
    registry: contractId(6),
    registryName: 'decoy-pool',
  },
  tagHash: h('2'),
  tripwireExe: { type: 'wasm', hash: h('a') },
  sentinelExe: { type: 'wasm', hash: h('f') },
  pools: [
    { address: DECOY, exe: ref },
    { address: PROD, exe: ref },
  ],
  registryLatest: h('2'),
  source: SOURCE,
  release: RELEASE,
  tripwireMeta: meta('tripwire'),
  tagMeta: meta('pool-v2'),
  governance: null,
  owner: null,
  ownerExe: null,
  ownerThreshold: null,
  ...over,
});

const failed = (i: VerifyInput) =>
  verifyChecks(i)
    .checks.filter((c) => !c.ok)
    .map((c) => c.id);

describe('verifyChecks', () => {
  test('a deployment that matches the Registry and the build is verified', () => {
    const v = verifyChecks(input());
    expect(v.verified).toBe(true);
    expect(v.checks).toHaveLength(6);
    expect(v.checks.find((c) => c.id === 'tag-source')?.actual).toBe('pool_v2');
  });

  test('a tripwire running other code fails tripwire-source', () => {
    expect(failed(input({ tripwireExe: { type: 'wasm', hash: h('b') } }))).toEqual([
      'tripwire-source',
    ]);
  });

  test('a pool pinned to its own Wasm or another tag fails pools-follow-tag', () => {
    const v = verifyChecks(
      input({
        pools: [
          { address: DECOY, exe: ref },
          { address: PROD, exe: { type: 'wasm', hash: h('2') } },
          { address: contractId(8), exe: { ...ref, tag: 'other' } },
        ],
      }),
    );
    expect(v.verified).toBe(false);
    const c = v.checks.find((x) => x.id === 'pools-follow-tag');
    expect(c?.actual).toBe('1 of 3');
  });

  test('a tag the Registry does not list as latest fails tag-published', () => {
    expect(failed(input({ registryLatest: h('9') }))).toEqual(['tag-published']);
    expect(failed(input({ registryLatest: null }))).toEqual(['tag-published']);
  });

  test('a frozen fleet is checked against the frozen build, not the Registry', () => {
    const frozen = input({
      status: { state: 'frozen', reason: 'claimed', by: TRIPWIRE, ledger: 400 },
      tagHash: h('f'),
      registryLatest: h('2'),
    });
    expect(verifyChecks(frozen).verified).toBe(true);
  });

  test('a tag hash this repo never built fails tag-source and tag-published', () => {
    expect(failed(input({ tagHash: h('c') }))).toEqual(['tag-published', 'tag-source']);
  });

  test('a sentinel that lost the frozen code fails frozen-source', () => {
    expect(failed(input({ sentinelExe: null }))).toEqual(['frozen-source']);
    expect(failed(input({ config: { ...input().config, frozenHash: h('e') } }))).toContain(
      'frozen-source',
    );
  });

  test('without recorded build hashes nothing source-related can pass', () => {
    expect(failed(input({ source: null }))).toEqual([
      'tripwire-source',
      'tag-source',
      'frozen-source',
    ]);
  });

  test('an empty fleet is not verified', () => {
    expect(failed(input({ pools: [] }))).toEqual(['pools-follow-tag']);
  });
});

describe('sourceHashes', () => {
  test('reads the wasm map from the proofs file', () => {
    expect(sourceHashes({ wasm: SOURCE })).toEqual(SOURCE);
  });

  test('rejects a missing or malformed map', () => {
    expect(sourceHashes(null)).toBeNull();
    expect(sourceHashes({})).toBeNull();
    expect(sourceHashes({ wasm: { tripwire: 'xyz', pool_frozen: h('f') } })).toBeNull();
  });
});

describe('sep58-build check', () => {
  test('passes when both Wasm record the release', () => {
    expect(failed(input())).toEqual([]);
  });
  test('fails on another build image', () => {
    const v = verifyChecks(
      input({
        tripwireMeta: meta('tripwire', { bldimg: [`docker.io/evil/cli@sha256:${h('d')}`] }),
      }),
    );
    expect(v.verified).toBe(false);
    expect(v.checks.find((c) => c.id === 'sep58-build')?.actual).toStartWith(
      'bldimg docker.io/evil',
    );
  });
  test('fails when the pool Wasm names another source archive', () => {
    expect(failed(input({ tagMeta: meta('pool-v2', { source_sha256: [h('6')] }) }))).toEqual([
      'sep58-build',
    ]);
  });
  test('fails without --locked, or for the wrong package', () => {
    expect(
      failed(input({ tripwireMeta: meta('tripwire', { bldopt: ['--package=tripwire'] }) })),
    ).toEqual(['sep58-build']);
    expect(failed(input({ tagMeta: meta('exploit-demo') }))).toEqual(['sep58-build']);
  });
  test('fails when a Wasm has no meta or the proofs file has no release', () => {
    expect(failed(input({ tripwireMeta: null }))).toEqual(['sep58-build']);
    expect(failed(input({ release: null }))).toEqual(['sep58-build']);
  });
  test('sourceRelease accepts only the official stellar-cli image', () => {
    expect(sourceRelease({ release: RELEASE })).toEqual(RELEASE);
    expect(
      sourceRelease({ release: { ...RELEASE, image: `ghcr.io/x/y@sha256:${h('c')}` } }),
    ).toBeNull();
    expect(sourceRelease({})).toBeNull();
  });
});

describe('owner-multisig check', () => {
  const ACCOUNT = contractId(9);
  const GOV = {
    account: ACCOUNT,
    accountWasm: h('9'),
    thresholdPolicy: contractId(8),
    threshold: 2,
    signers: ['G1', 'G2', 'G3'],
  };
  const governed = (over: Partial<VerifyInput> = {}) =>
    input({
      governance: GOV,
      owner: ACCOUNT,
      ownerExe: { type: 'wasm', hash: h('9') },
      ownerThreshold: 2,
      ...over,
    });
  test('absent without governance in the proofs file', () => {
    expect(verifyChecks(input()).checks.some((c) => c.id === 'owner-multisig')).toBe(false);
  });
  test('passes when the owner is the recorded 2-of-3 account', () => {
    const v = verifyChecks(governed());
    expect(v.verified).toBe(true);
    expect(v.checks.find((c) => c.id === 'owner-multisig')?.label).toContain('2 of 3 signers');
  });
  test('fails when a single key owns the tripwire again', () => {
    expect(failed(governed({ owner: 'GAAAA', ownerExe: null }))).toEqual(['owner-multisig']);
  });
  test('fails when the account runs other code or the threshold dropped', () => {
    expect(failed(governed({ ownerExe: { type: 'wasm', hash: h('8') } }))).toEqual([
      'owner-multisig',
    ]);
    expect(failed(governed({ ownerThreshold: 1 }))).toEqual(['owner-multisig']);
    expect(failed(governed({ ownerThreshold: null }))).toEqual(['owner-multisig']);
  });
  test('names a weighted quorum by its recorded rule', () => {
    const rule = 'ML-DSA-65 plus 2 of 3 Ed25519';
    const v = verifyChecks(
      governed({ governance: { ...GOV, threshold: 4, rule }, ownerThreshold: 4 }),
    );
    expect(v.verified).toBe(true);
    expect(v.checks.find((c) => c.id === 'owner-multisig')?.label).toContain(rule);
  });
  test('sourceGovernance validates the record', () => {
    expect(sourceGovernance({ governance: GOV })).toEqual(GOV);
    expect(sourceGovernance({ governance: { ...GOV, threshold: 0 } })).toBeNull();
    expect(sourceGovernance(null)).toBeNull();
  });
});
