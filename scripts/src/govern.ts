/**
 * Moves the tripwire's ownership from one admin key to an OpenZeppelin smart account
 * (stellar-accounts v0.8.0, already on testnet) whose default rule needs 2 of 3
 * Ed25519 signers through the v0.8.0 threshold policy. Then proves it on chain:
 * one governor alone is refused, two governors propose and cancel a patch.
 *
 * Idempotent: an existing account in proofs/testnet.json is reused.
 */
import { Address, Operation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { createEd25519Signer, signerToScVal } from "smart-account-kit";
import { ACCOUNT_WASM, ED25519_VERIFIER, THRESHOLD_POLICY, asAccount, ed25519, proofOf } from "./lib/owner";
import {
  expectFailure,
  explorer,
  invoke,
  loadKeys,
  read,
  readProofs,
  sc,
  server,
  submit,
  writeProofs,
  type TxProof,
} from "./lib/chain";

const THRESHOLD = 2;

const proofs = readProofs();
if (!proofs) throw new Error("proofs/testnet.json is missing: run `bun run demo` first");
const tripwire: string = proofs.contracts.tripwire;
const { admin, governor1, governor2, governor3 } = await loadKeys(["admin", "governor1", "governor2", "governor3"]);
const governors = [governor1!, governor2!, governor3!];

const txs: TxProof[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);

const currentOwner = String(await read(tripwire, "get_owner"));
let account: string | undefined =
  proofs.governance?.account ?? (currentOwner !== admin!.publicKey() ? currentOwner : undefined);
// Resume after an interrupted run: record its transactions by hash.
for (const [label, hash] of (process.env.GOV_TXS ?? "").split(",").filter(Boolean).map((p) => p.split("="))) {
  txs.push(await proofOf(hash!, label!));
}
if (!account) {
  console.log("1. deploy a 2-of-3 OpenZeppelin smart account from the Wasm already on testnet");
  const signers = governors.map((g) =>
    signerToScVal(createEd25519Signer(ED25519_VERIFIER, Buffer.from(g.rawPublicKey()))),
  );
  const policies = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: new Address(THRESHOLD_POLICY).toScVal(),
      val: nativeToScVal({ threshold: THRESHOLD }, { type: { threshold: ["symbol", "u32"] } }),
    }),
  ]);
  const created = keep(
    await submit(
      admin!,
      Operation.createCustomContract({
        address: new Address(admin!.publicKey()),
        wasmHash: Buffer.from(ACCOUNT_WASM, "hex"),
        salt: randomBytes(32),
        constructorArgs: [xdr.ScVal.scvVec(signers), policies],
      }),
      "deploy 2-of-3 smart account",
    ),
  );
  account = Address.fromScVal(created.returnValue!).toString();
  console.log(`  account ${account}`);
}

if (currentOwner !== account) {
  console.log("2. hand the tripwire to the smart account (two steps: transfer, then accept)");
  const latest = (await server.getLatestLedger()).sequence;
  keep(await submit(admin!, invoke(tripwire, "transfer_ownership", [sc.addr(account), sc.u32(latest + 1_000)]), "transfer_ownership to smart account"));
  keep(await submit(admin!, await asAccount(admin!, account, tripwire, "accept_ownership", [], [ed25519(governor1!), ed25519(governor2!)]), "accept_ownership (2 of 3 governors)"));
}
console.log(`  owner ${String(await read(tripwire, "get_owner"))}`);

console.log("3. owner actions now need 2 of 3 governors");
const refusals: { label: string; expected: string; error: string; code?: number }[] = [];
const hashHex = Buffer.from((await read(tripwire, "tag_hash")) as Uint8Array).toString("hex");
const proposeArgs = [sc.bytes(hashHex), sc.str("0.0.0-governance-drill")];
refusals.push({
  label: "no governor signature (the old admin key alone) cannot propose a patch",
  expected: "auth failure",
  ...(await expectFailure(admin!.publicKey(), await asAccount(admin!, account, tripwire, "propose_patch", proposeArgs, []))),
});
refusals.push({
  label: "one governor cannot propose a patch",
  expected: "#3202 from the threshold policy",
  ...(await expectFailure(admin!.publicKey(), await asAccount(admin!, account, tripwire, "propose_patch", proposeArgs, [ed25519(governor3!)]))),
});
for (const r of refusals) console.log(`  refused: ${r.label}: ${r.error}`);
keep(await submit(admin!, await asAccount(admin!, account, tripwire, "propose_patch", proposeArgs, [ed25519(governor2!), ed25519(governor3!)]), "propose_patch (governors 2 and 3)"));
keep(await submit(admin!, await asAccount(admin!, account, tripwire, "cancel_patch", [], [ed25519(governor1!), ed25519(governor3!)]), "cancel_patch (governors 1 and 3)"));
console.log(`  pending after cancel: ${JSON.stringify(await read(tripwire, "pending"))}`);

writeProofs({
  ...proofs,
  governance: {
    account,
    accountWasm: ACCOUNT_WASM,
    verifier: ED25519_VERIFIER,
    thresholdPolicy: THRESHOLD_POLICY,
    threshold: THRESHOLD,
    signers: governors.map((g) => g.publicKey()),
    ranAt: new Date().toISOString(),
    refusals,
  },
  transactions: [...proofs.transactions, ...txs],
});
console.log(`\naccount ${explorer("contract", account)}\nwrote proofs/testnet.json (${txs.length} txs, ${refusals.length} refusals)`);
