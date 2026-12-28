/** The claimer's test sample (zk/anon_claim_contract/tests/common) and the testnet run in proofs/zk.json. */
import { Networks, StrKey, TransactionBuilder, humanizeEvents, scValToNative, xdr } from "@stellar/stellar-sdk";
import { fromHex, toHex, type Bytes32, type Hasher, type Note, wasmHash } from "./zk-browser-proof";

const field = (x: bigint) => {
  const b = new Uint8Array(32);
  new DataView(b.buffer).setBigUint64(24, x);
  return b;
};

export const SAMPLE = {
  hunterIndex: 2,
  leaves: 5,
  recipient: StrKey.encodeContract(new Uint8Array(32).fill(0xb0) as Buffer),
  tripwire: StrKey.encodeContract(new Uint8Array(32).fill(0x7a) as Buffer),
};

/** Note and leaves of the sample claim, built from fixtures/exploit.wasm like `common::leaves`. */
export async function sampleClaim(h: Hasher, exploitWasm: Uint8Array): Promise<{ note: Note; leaves: Bytes32[] }> {
  const note: Note = { nullifier: field(0x0dec0a11f00dn), secret: field(0x5ec2e7babe42n), wasmHash: await wasmHash(exploitWasm) };
  const leaves: Bytes32[] = [];
  for (let i = 0; i < SAMPLE.leaves; i++) {
    if (i === SAMPLE.hunterIndex) leaves.push(await h.leaf(note.nullifier, note.secret, note.wasmHash));
    else leaves.push(await h.leaf(field(1000n + BigInt(i)), field(2000n + BigInt(i)), await wasmHash(new Uint8Array(7).fill(i))));
  }
  return { note, leaves };
}

export interface TestnetRun {
  tripwire: string;
  recipient: string;
  /** `committed` events in index order: leaf and the root the claimer recorded after it. */
  commits: { index: number; leaf: string; root: string }[];
  /** `claim_anon`'s public_inputs argument as submitted on chain. */
  claimPublicInputs: Uint8Array;
}

/** Decodes the stored envelopes and result meta of proofs/zk.json; no network. */
export function testnetRun(proofs: any): TestnetRun {
  const commits: TestnetRun["commits"] = [];
  let claimPublicInputs: Uint8Array | undefined;
  for (const t of proofs.transactions as any[]) {
    if (t.label.startsWith("commit")) {
      const meta = xdr.TransactionMeta.fromXDR(t.resultMetaXdr, "base64");
      if (meta.type !== "v4") throw new Error(`unexpected meta ${meta.type}`);
      for (const e of humanizeEvents(meta.v4.operations.flatMap((op) => op.events))) {
        if (String(e.topics[0]) !== "committed") continue;
        const v = e.data as { index: number; leaf: Uint8Array; root: Uint8Array };
        commits.push({ index: Number(v.index), leaf: toHex(v.leaf), root: toHex(v.root) });
      }
    }
    if (t.hash === proofs.zk.claimTx) {
      const tx = TransactionBuilder.fromXDR(t.envelopeXdr, Networks.TESTNET) as any;
      const args = tx.operations[0].func.invokeContract.args as xdr.ScVal[];
      claimPublicInputs = new Uint8Array(scValToNative(args[1]!));
    }
  }
  if (!claimPublicInputs) throw new Error("proofs/zk.json has no claim_anon envelope");
  return {
    tripwire: proofs.contracts.tripwire,
    recipient: proofs.zk.recipient,
    commits: commits.sort((a, b) => a.index - b.index),
    claimPublicInputs,
  };
}

export const leafBytes = (r: TestnetRun) => r.commits.map((c) => fromHex(c.leaf));
