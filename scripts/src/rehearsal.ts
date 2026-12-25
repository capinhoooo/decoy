/**
 * A throwaway fleet on the vulnerable pool-v1 build, for showing a real, successful
 * claim live (the main fleet is patched, so claims there refuse with #4). Writes only
 * proofs/rehearsal.json; proofs/testnet.json and the main fleet are never touched.
 * Uses the Wasm already on chain, so it costs deploy fees, not uploads.
 *
 *   bun run rehearsal    then point the rehearsal sites at the printed tripwire.
 */
import { Address, Operation } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { PROOFS, contractIdFor, ensureUploaded, invoke, loadKeys, read, readProofs, sc, submit, writeProofs } from "./lib/chain";

if (basename(PROOFS) !== "rehearsal.json") {
  throw new Error(`PROOFS_PATH must point at proofs/rehearsal.json, not ${PROOFS}: this must never rewrite the main proofs`);
}

console.log("1. deploy a fresh, armed fleet on pool-v1 (the build with the planted bug)");
const deploy = Bun.spawnSync(["bun", "src/deploy.ts"], { env: process.env, stdout: "inherit", stderr: "inherit" });
if (deploy.exitCode !== 0) throw new Error("deploy failed");

const proofs = readProofs();
const { tripwire, decoy, tokens } = proofs.contracts;
const { admin } = await loadKeys(["admin"]);

console.log("2. deploy and fund the reference exploit (anyone may deploy it; the claimer is whoever commits first)");
const salt = randomBytes(32);
const exploit = contractIdFor(admin!.publicKey(), salt);
await submit(
  admin!,
  Operation.createCustomContract({
    address: new Address(admin!.publicKey()),
    wasmHash: Buffer.from(await ensureUploaded(admin!, "exploit_demo"), "hex"),
    salt,
    constructorArgs: [],
  }),
  "deploy reference exploit",
);
const [ra, rb] = (await read(decoy, "state")) as bigint[];
await submit(admin!, invoke(tokens.DCA, "transfer", [sc.addr(admin!.publicKey()), sc.addr(exploit), sc.i128(ra!)]), "fund exploit DCA");
await submit(admin!, invoke(tokens.DCB, "transfer", [sc.addr(admin!.publicKey()), sc.addr(exploit), sc.i128(rb!)]), "fund exploit DCB");

writeProofs({ ...proofs, rehearsal: { exploit, createdAt: new Date().toISOString() } });
console.log(`\nrehearsal tripwire ${tripwire}\nreference exploit  ${exploit}\nstatus ${JSON.stringify(await read(tripwire, "status"))}`);
