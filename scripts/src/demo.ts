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

/** admin issues DCA/DCB: transfers from the issuer mint, enough to match a pool's reserves. */
async function fundLike(target: string, pool: string, label: string) {
  const [ra, rb] = (await read(pool, "state")) as bigint[];
  keep(await submit(admin, invoke(tokens.DCA, "transfer", [sc.addr(admin.publicKey()), sc.addr(target), sc.i128(ra)]), `${label} DCA`));
  keep(await submit(admin, invoke(tokens.DCB, "transfer", [sc.addr(admin.publicKey()), sc.addr(target), sc.i128(rb)]), `${label} DCB`));
}

/** Commits (hunter, exploit, salt) and binds the exploit's wasm hash to this hunter. */
async function commit(who: typeof hunter, exploit: string, wasm: string, salt: string, label: string) {
  const c = (await read(tripwire, "commitment_of", [sc.addr(who.publicKey()), sc.addr(exploit), sc.bytes(salt)])) as Buffer;
  keep(
    await submit(
      who,
      invoke(tripwire, "commit", [sc.addr(who.publicKey()), sc.bytes(Buffer.from(c).toString("hex")), sc.bytes(wasmHash(wasm))]),
      label,
    ),
  );
}

const claimOp = (who: string, exploit: string, salt: string) =>
  invoke(tripwire, "claim", [sc.addr(who), sc.addr(exploit), sc.bytes(salt)]);

console.log("1. greedy exploit: drains the decoy AND a production pool");
const greedySalt = randomBytes(32);
const greedy = contractIdFor(hunter.publicKey(), greedySalt);
const greedyReveal = randomBytes(32).toString("hex");
await commit(hunter, greedy, "exploit_greedy", greedyReveal, "commit (greedy)");
await deployExploit(hunter, "exploit_greedy", [sc.addr(production[0])], greedySalt, "deploy greedy exploit");
await fundLike(greedy, production[0], "fund greedy");
await waitLedgers(1);
refusals.push({
  label: "greedy exploit refused",
  expected: "#5 GreedyExploit",
  ...(await expectFailure(hunter.publicKey(), claimOp(hunter.publicKey(), greedy, greedyReveal))),
});
console.log(`  refused: ${refusals.at(-1)!.error}`);

console.log("2. hunter commits BEFORE the exploit exists on-chain");
const exSalt = randomBytes(32);
const exploit = contractIdFor(hunter.publicKey(), exSalt);
const reveal = randomBytes(32).toString("hex");
await commit(hunter, exploit, "exploit_demo", reveal, "commit (hunter)");
await deployExploit(hunter, "exploit_demo", [], exSalt, "deploy exploit");
await fundLike(exploit, decoy, "fund exploit");

console.log("3. a front-runner copies the visible exploit and the revealed salt");
refusals.push({
  label: "front-runner without a commit refused",
  expected: "#13 NoCommit",
  ...(await expectFailure(thief.publicKey(), claimOp(thief.publicKey(), exploit, reveal))),
});
await commit(thief, exploit, "exploit_demo", reveal, "commit (front-runner, too late)");
// One ledger later the copier's commit is old enough; it still loses on priority.
await waitLedgers(1);
refusals.push({
  label: "front-runner who also commits to the hunter's exploit refused",
  expected: "#18 NotFirstCommit",
  ...(await expectFailure(thief.publicKey(), claimOp(thief.publicKey(), exploit, reveal))),
});

