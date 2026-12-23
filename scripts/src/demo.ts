/**
 * The full Decoy story on testnet, against the fleet from deploy.ts:
 *   1. a greedy exploit (decoy + production) is refused
 *   2. a front-runner without an older commit is refused
 *   3. the hunter's claim drains the decoy, pays the bounty and freezes the fleet in ONE tx
 *   4. LPs can still withdraw from a frozen pool; swaps are refused
 *   5. an early or unpublished patch is refused (the timelock and Registry gate)
 * Every tx is appended to proofs/testnet.json with full XDR; refusals are recorded
 * as simulation errors, because the CLI and RPC will not accept a failing tx.
 */
import { Address, Operation } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import {
  contractIdFor,
  ensureUploaded,
  expectFailure,
  explorer,
  invoke,
  loadKeys,
  nextVersion,
  read,
  readProofs,
  sc,
  server,
  submit,
  wasmHash,
  writeProofs,
  type TxProof,
} from "./lib/chain";

const proofs = readProofs();
if (!proofs?.contracts?.tripwire) throw new Error("run `bun run deploy` first");
const { tripwire, decoy, production, tokens } = proofs.contracts as {
  tripwire: string;
  decoy: string;
  production: string[];
  tokens: { DCA: string; DCB: string };
};

const txs: TxProof[] = [];
const refusals: { label: string; expected: string; error: string; code?: number }[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);

const { admin, hunter, thief } = await loadKeys(["admin", "hunter", "thief"]);
const status = await read(tripwire, "status");
if (JSON.stringify(status) !== JSON.stringify(["Armed"])) {
  throw new Error(`fleet is not armed (${JSON.stringify(status)}); run \`bun run deploy\` for a fresh fleet`);
}

async function waitLedgers(n: number) {
  const start = (await server.getLatestLedger()).sequence;
  while ((await server.getLatestLedger()).sequence < start + n) await Bun.sleep(1_000);
}

/** Deploys a contract owned by `who`; the address is known before the tx lands. */
async function deployExploit(who: typeof hunter, wasm: string, args: any[], salt: Buffer, label: string) {
  keep(
    await submit(
      who,
      Operation.createCustomContract({
        address: new Address(who.publicKey()),
        wasmHash: Buffer.from(await ensureUploaded(who, wasm), "hex"),
        salt,
        constructorArgs: args,
      }),
      label,
    ),
  );
}

