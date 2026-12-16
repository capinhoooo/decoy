import { Address, Contract, xdr } from '@stellar/stellar-sdk';
import type { Soroban } from './soroban.ts';

export interface TtlReport {
  latestLedger: number;
  tripwireInstance: number | null;
  /** The tag entry: if it is archived, no pool on the tag can be called at all. */
  tagEntry: number | null;
  /** Code entry of the wasm the tag resolves to. */
  code: number | null;
  codeHash: string | null;
  /** Plain-Wasm instance of the frozen build; keeping it alive keeps the frozen code alive. */
  sentinelInstance: number | null;
  sentinelCode: number | null;
  sentinelCodeHash: string | null;
  pools: { address: string; liveUntilLedgerSeq: number | null }[];
  /** Smallest liveUntilLedgerSeq minus latestLedger across present entries. */
  minLedgersLeft: number | null;
  /** Entries not found: archived or never created. A bump cannot restore these. */
  missing: string[];
}

export function tagKey(owner: string, tag: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(owner).toScAddress(),
      key: xdr.ScVal.scvExecutableTag(tag),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

const codeKey = (hash: string) =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash, 'hex') }));

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

