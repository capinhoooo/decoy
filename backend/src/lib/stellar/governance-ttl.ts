import { Address, Contract, StrKey, xdr } from '@stellar/stellar-sdk';
import type { Soroban } from './soroban.ts';

const DAY_LEDGERS = 17_280;
/** Extend when any dependency has less than this left. */
export const GOVERNANCE_EXTEND_BELOW = 7 * DAY_LEDGERS;
/** Extend to this; it covers a judging window even if the worker stops. */
export const GOVERNANCE_EXTEND_TO = 30 * DAY_LEDGERS;

export interface GovernanceTtl {
  keys: xdr.LedgerKey[];
  /** Smallest liveUntilLedgerSeq minus the latest ledger, across present entries. */
  minLedgersLeft: number | null;
  /** Archived or missing entries: an extension cannot bring these back. */
  missing: string[];
}

/**
 * Contracts the tripwire's owner depends on but nobody here owns: the smart
 * account, its policy and its verifiers (proofs `governance`, written by govern.ts).
 */
export function governanceIds(proofs: Record<string, unknown> | null): string[] {
  const g = proofs?.governance as Record<string, unknown> | undefined;
  const pq = g?.mlDsa as Record<string, unknown> | undefined;
  const ids = [g?.account, g?.thresholdPolicy, g?.verifier, pq?.verifier];
  return [
    ...new Set(ids.filter((v): v is string => typeof v === 'string' && StrKey.isValidContract(v))),
  ];
}

export const shouldExtendGovernance = (t: GovernanceTtl) =>
  t.keys.length > 0 && (t.minLedgersLeft === null || t.minLedgersLeft < GOVERNANCE_EXTEND_BELOW);

const codeKey = (hash: Uint8Array) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash) }));

/** Two getLedgerEntries calls: the instances, then the code they run. */
export async function governanceTtl(soroban: Soroban, ids: string[]): Promise<GovernanceTtl> {
  if (!ids.length) return { keys: [], minLedgersLeft: null, missing: [] };
  const res = await soroban.entries(ids.map((id) => new Contract(id).getFootprint()));
  const live: number[] = [];
  const found = new Set<string>();
  const codes = new Map<string, Uint8Array>();
  for (const e of res.entries) {
    if (e.val.type !== 'contractData' || e.val.contractData.val.type !== 'scvContractInstance')
      continue;
    found.add(Address.fromScAddress(e.val.contractData.contract).toString());
    if (e.liveUntilLedgerSeq !== undefined) live.push(e.liveUntilLedgerSeq);
    const exe = e.val.contractData.val.instance.executable;
    if (exe.type === 'contractExecutableWasm') {
      const h = exe.wasmHash.value;
      codes.set(Buffer.from(h).toString('hex'), h);
    }
  }
  const missing = ids.filter((id) => !found.has(id)).map((id) => `instance ${id}`);
  const codeKeys = [...codes.values()].map(codeKey);
  if (codeKeys.length) {
    const c = await soroban.entries(codeKeys);
    const seen = new Set<string>();
    for (const e of c.entries) {
      if (e.val.type !== 'contractCode') continue;
      seen.add(Buffer.from(e.val.contractCode.hash.value).toString('hex'));
      if (e.liveUntilLedgerSeq !== undefined) live.push(e.liveUntilLedgerSeq);
    }
    for (const h of codes.keys()) if (!seen.has(h)) missing.push(`code ${h}`);
  }
  const keys = [
    ...ids.filter((id) => found.has(id)).map((id) => new Contract(id).getFootprint()),
    ...codeKeys,
  ];
  return {
    keys,
    minLedgersLeft: live.length ? Math.min(...live) - res.latestLedger : null,
    missing,
  };
}
