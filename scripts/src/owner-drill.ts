/**
 * Live owner drill on the main fleet, for the demo video. Reads proofs/testnet.json and never writes it.
 * The tripwire owner is the hybrid smart account (ML-DSA-65 weight 2, three Ed25519 weight 1, threshold 4):
 * quorums without the post-quantum key are refused, then a patch is proposed and cancelled with it.
 */
import type { AuthDigestSigner } from "smart-account-kit";
import { basename } from "node:path";
import { PROOFS, expectFailure, explorer, loadKeys, read, readProofs, sc, submit } from "./lib/chain";
import { asAccount, ed25519, mlDsa, pqSeed } from "./lib/owner";

if (basename(PROOFS) !== "testnet.json") throw new Error("owner drill runs on the main fleet");
const p = readProofs();
const tripwire: string = p.contracts.tripwire;
const account: string = p.governance?.account;
if (!account || !p.governance?.mlDsa) throw new Error("the owner is not the hybrid post-quantum account");
const { admin, governor1, governor2, governor3 } = await loadKeys(["admin", "governor1", "governor2", "governor3"]);
const [g1, g2, g3] = [ed25519(governor1!), ed25519(governor2!), ed25519(governor3!)];
const pq = mlDsa(pqSeed());
const step = (s: string) => console.log(`\n▶ ${s}`);

step(`owner of ${tripwire.slice(0, 6)}…: ${String(await read(tripwire, "get_owner"))}`);
console.log("  rule: ML-DSA-65 weighs 2, each Ed25519 governor weighs 1, threshold 4");
const args = [sc.bytes(Buffer.from((await read(tripwire, "tag_hash")) as Uint8Array).toString("hex")), sc.str("0.0.0-pq-drill")];

const attempts: [string, AuthDigestSigner[]][] = [
  ["all three Ed25519 governors, no ML-DSA (weight 3)", [g1, g2, g3]],
  ["ML-DSA plus one Ed25519 governor (weight 3)", [pq, g1]],
];
for (const [label, signers] of attempts) {
  step(`propose_patch signed by ${label}`);
  const r = await expectFailure(admin!.publicKey(), await asAccount(admin!, account, tripwire, "propose_patch", args, signers));
  console.log(`  refused: ${r.code ? `#${r.code} ` : ""}${r.error.replace("HostError: ", "")}`);
}

step("propose_patch signed by ML-DSA plus governors 2 and 3 (weight 4)");
const prop = await submit(admin!, await asAccount(admin!, account, tripwire, "propose_patch", args, [pq, g2, g3]), "propose_patch (ML-DSA + 2 Ed25519)");
console.log(`  ${explorer("tx", prop.proof.hash)}`);
console.log(`  pending: ${JSON.stringify(await read(tripwire, "pending"), (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("hex").slice(0, 12) + "…" : v))}`);

step("cancel_patch signed by ML-DSA plus governors 1 and 3");
const cancel = await submit(admin!, await asAccount(admin!, account, tripwire, "cancel_patch", [], [pq, g1, g3]), "cancel_patch (ML-DSA + 2 Ed25519)");
console.log(`  ${explorer("tx", cancel.proof.hash)}`);
console.log(`  pending: ${JSON.stringify(await read(tripwire, "pending"))}`);
