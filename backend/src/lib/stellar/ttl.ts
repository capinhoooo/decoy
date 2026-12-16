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

/**
 * Two getLedgerEntries calls: instances (tripwire, sentinel, pools) plus the tag
 * entry, then the code entries the tag and the sentinel point to.
 */
export async function ttlReport(
  soroban: Soroban,
  tripwireId: string,
  pools: string[],
  tag: string,
  sentinel: string,
): Promise<TtlReport> {
  const ids = [tripwireId, sentinel, ...pools];
  const res = await soroban.entries([...ids.map((id) => new Contract(id).getFootprint()), tagKey(tripwireId, tag)]);
  const instance = new Map<string, number | null>();
  let tagEntry: number | null = null;
  let codeHash: string | null = null;
  let sentinelCodeHash: string | null = null;
  for (const e of res.entries) {
    if (e.val.type !== 'contractData') continue;
    const d = e.val.contractData;
    if (d.key.type === 'scvLedgerKeyContractInstance') {
      const id = Address.fromScAddress(d.contract).toString();
      instance.set(id, e.liveUntilLedgerSeq ?? null);
      if (id === sentinel && d.val.type === 'scvContractInstance') {
        const exe = d.val.instance.executable;
        if (exe.type === 'contractExecutableWasm') sentinelCodeHash = hex(exe.wasmHash.value);
      }
    } else if (d.key.type === 'scvExecutableTag') {
      tagEntry = e.liveUntilLedgerSeq ?? null;
      if (d.val.type === 'scvBytes') codeHash = hex(d.val.bytes.value);
    }
  }

  const hashes = [...new Set([codeHash, sentinelCodeHash].filter((h): h is string => h !== null))];
  const codeTtl = new Map<string, number | null>();
  if (hashes.length) {
    const codes = await soroban.entries(hashes.map(codeKey));
    for (const e of codes.entries) {
      if (e.val.type === 'contractCode') codeTtl.set(hex(e.val.contractCode.hash.value), e.liveUntilLedgerSeq ?? null);
    }
  }
  const code = codeHash ? (codeTtl.get(codeHash) ?? null) : null;
  const sentinelCode = sentinelCodeHash ? (codeTtl.get(sentinelCodeHash) ?? null) : null;

  const missing: string[] = [];
  if (!instance.has(tripwireId)) missing.push(`tripwire instance ${tripwireId}`);
  if (tagEntry === null) missing.push(`tag entry ${tag}`);
  if (codeHash && code === null) missing.push(`code ${codeHash}`);
  if (!instance.has(sentinel)) missing.push(`sentinel instance ${sentinel}`);
  if (sentinelCodeHash && sentinelCode === null) missing.push(`sentinel code ${sentinelCodeHash}`);
  for (const p of pools) if (!instance.has(p)) missing.push(`pool instance ${p}`);

  const live = [
    instance.get(tripwireId),
    tagEntry,
    code,
    instance.get(sentinel),
    sentinelCode,
    ...pools.map((p) => instance.get(p)),
  ].filter((v): v is number => typeof v === 'number');
  return {
    latestLedger: res.latestLedger,
    tripwireInstance: instance.get(tripwireId) ?? null,
    tagEntry,
    code,
    codeHash,
    sentinelInstance: instance.get(sentinel) ?? null,
    sentinelCode,
    sentinelCodeHash,
    pools: pools.map((address) => ({ address, liveUntilLedgerSeq: instance.get(address) ?? null })),
    minLedgersLeft: live.length ? Math.min(...live) - res.latestLedger : null,
    missing,
  };
}
