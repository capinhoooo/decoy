import { z } from 'zod';
import type { Executable } from '../lib/stellar/soroban.ts';
import type { ContractMeta } from '../lib/stellar/wasm-meta.ts';
import type { FleetStatus, TripwireConfig } from '../lib/stellar/tripwire.ts';

const HASH = /^[0-9a-f]{64}$/;

/** Hashes of `stellar contract build --locked` from this repo, as recorded in proofs/testnet.json. */
const sourceSchema = z.object({
  tripwire: z.string().regex(HASH),
  pool_frozen: z.string().regex(HASH),
  pool_v1: z.string().regex(HASH).optional(),
  pool_v2: z.string().regex(HASH).optional(),
});
export type SourceHashes = z.infer<typeof sourceSchema>;

export function sourceHashes(proofs: Record<string, unknown> | null): SourceHashes | null {
  const r = sourceSchema.safeParse(proofs?.wasm);
  return r.success ? r.data : null;
}

/** SEP-58 release: the pinned build image and the source archive the deployed Wasm records. */
const releaseSchema = z.object({
  image: z.string().regex(/^docker\.io\/stellar\/stellar-cli@sha256:[0-9a-f]{64}$/),
  sha256: z.string().regex(HASH),
  archive: z.string().min(1),
});
export type Release = z.infer<typeof releaseSchema>;

export function sourceRelease(proofs: Record<string, unknown> | null): Release | null {
  const r = releaseSchema.safeParse(proofs?.release);
  return r.success ? r.data : null;
}

/** The tripwire's owner as a smart account: written by `bun run govern`. */
const governanceSchema = z.object({
  account: z.string().regex(/^C[A-Z2-7]{55}$/),
  accountWasm: z.string().regex(HASH),
  thresholdPolicy: z.string().regex(/^C[A-Z2-7]{55}$/),
  threshold: z.number().int().min(1),
  signers: z.array(z.string()).min(1),
  /** Human description of the quorum, e.g. "ML-DSA-65 plus 2 of 3 Ed25519". */
  rule: z.string().min(1).optional(),
});
export type Governance = z.infer<typeof governanceSchema>;

export function sourceGovernance(proofs: Record<string, unknown> | null): Governance | null {
  const r = governanceSchema.safeParse(proofs?.governance);
  return r.success ? r.data : null;
}

/** Why a Wasm's SEP-58 fields do not match the release, or null when they do. */
export function sep58Mismatch(
  meta: ContractMeta | null,
  release: Release,
  packages: string[],
): string | null {
  if (!meta) return 'Wasm not readable';
  const one = (k: string) => meta.get(k)?.[0] ?? 'none';
  if (one('bldimg') !== release.image) return `bldimg ${one('bldimg')}`;
  if (one('source_sha256') !== release.sha256) return `source_sha256 ${one('source_sha256')}`;
  const opts = meta.get('bldopt') ?? [];
  if (!opts.includes('--locked')) return 'no --locked';
  if (!packages.some((p) => opts.includes(`--package=${p}`)))
    return `not --package=${packages.join('|')}`;
  return null;
}

/** Everything the checks read, gathered live except `source`. */
export interface VerifyInput {
  tripwire: string;
  latestLedger: number;
  status: FleetStatus;
  config: TripwireConfig;
  tagHash: string | null;
  tripwireExe: Executable | null;
  sentinelExe: Executable | null;
  pools: { address: string; exe: Executable | null }[];
  /** Registry `fetch_hash(registryName, None)`: the latest published hash, null if none. */
  registryLatest: string | null;
  source: SourceHashes | null;
  release: Release | null;
  /** contractmetav0 of the tripwire's Wasm and of the Wasm the tag points at. */
  tripwireMeta: ContractMeta | null;
  tagMeta: ContractMeta | null;
  governance: Governance | null;
  owner: string | null;
  ownerExe: Executable | null;
  /** The threshold policy's `get_threshold(0, account)`, null when unread. */
  ownerThreshold: number | null;
}

export interface VerifyCheck {
  id:
    | 'tripwire-source'
    | 'pools-follow-tag'
    | 'tag-published'
    | 'tag-source'
    | 'frozen-source'
    | 'sep58-build'
    | 'owner-multisig';
  label: string;
  ok: boolean;
  expected: string;
  actual: string;
}

export interface VerifyView {
  tripwire: string;
  latestLedger: number;
  verified: boolean;
  checks: VerifyCheck[];
}

const POOL_PACKAGES = ['pool-v1', 'pool-v2', 'pool-frozen'];
const wasmHash = (e: Executable | null) => (e?.type === 'wasm' ? e.hash : null);
const show = (v: string | null) => v ?? 'none';

/** Pure: compares live chain state with the Registry and this repo's build hashes. */
export function verifyChecks(i: VerifyInput): VerifyView {
  const { config, source } = i;
  const known = source
    ? (Object.entries(source).find(([, h]) => h === i.tagHash)?.[0] ?? null)
    : null;
  const strays = i.pools.filter(
    (p) =>
      !(p.exe?.type === 'externalRef' && p.exe.owner === i.tripwire && p.exe.tag === config.tag),
  );
  const frozen = i.status.state === 'frozen';
  const tagWant = frozen ? config.frozenHash : i.registryLatest;
  const sentinelHash = wasmHash(i.sentinelExe);
  const sep58 = i.release
    ? (sep58Mismatch(i.tripwireMeta, i.release, ['tripwire']) ??
      sep58Mismatch(i.tagMeta, i.release, POOL_PACKAGES))
    : 'no release in proofs file';

  const checks: VerifyCheck[] = [
    {
      id: 'tripwire-source',
      label: 'Tripwire runs the Wasm this repo builds',
      ok: source !== null && wasmHash(i.tripwireExe) === source.tripwire,
      expected: show(source?.tripwire ?? null),
      actual: show(wasmHash(i.tripwireExe)),
    },
    {
      id: 'pools-follow-tag',
      label: `Every pool runs ExternalRef(tripwire, "${config.tag}")`,
      ok: i.pools.length > 0 && strays.length === 0,
      expected: `${i.pools.length} of ${i.pools.length}`,
      actual: `${i.pools.length - strays.length} of ${i.pools.length}`,
    },
    {
      id: 'tag-published',
      label: frozen
        ? 'Frozen: the tag points at the configured frozen build'
        : `Armed: the tag points at the latest ${config.registryName} in the Stellar Registry`,
      ok: i.tagHash !== null && i.tagHash === tagWant,
      expected: show(tagWant),
      actual: show(i.tagHash),
    },
    {
      id: 'tag-source',
      label: 'The tag hash is a build of this repo',
      ok: known !== null,
      expected: source ? Object.keys(source).join(' or ') : 'proofs file',
      actual: known ?? show(i.tagHash),
    },
    {
      id: 'frozen-source',
      label: "The frozen build is this repo's pool_frozen and its sentinel keeps it alive",
      ok:
        source !== null &&
        config.frozenHash === source.pool_frozen &&
        sentinelHash === config.frozenHash,
      expected: show(source?.pool_frozen ?? null),
      actual: `config ${config.frozenHash}, sentinel ${show(sentinelHash)}`,
    },
    {
      id: 'sep58-build',
      label:
        "Tripwire and live pool Wasm record their SEP-58 build: the pinned stellar-cli image, locked dependencies and this repo's source archive",
      ok: sep58 === null,
      expected: i.release ? `${i.release.archive} (${i.release.sha256})` : 'release in proofs file',
      actual: sep58 ?? `${i.release!.archive} (${i.release!.sha256})`,
    },
  ];
  const g = i.governance;
  if (g) {
    const code = wasmHash(i.ownerExe);
    checks.push({
      id: 'owner-multisig',
      label: `The owner is an OpenZeppelin smart account needing ${g.rule ?? `${g.threshold} of ${g.signers.length} signers`}, not one key`,
      ok: i.owner === g.account && code === g.accountWasm && i.ownerThreshold === g.threshold,
      expected: `${g.account}, threshold ${g.threshold}`,
      actual: `${show(i.owner)}, threshold ${i.ownerThreshold ?? 'unread'}`,
    });
  }
  return {
    tripwire: i.tripwire,
    latestLedger: i.latestLedger,
    verified: checks.every((c) => c.ok),
    checks,
  };
}
