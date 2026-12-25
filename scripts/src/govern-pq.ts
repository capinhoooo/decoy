/**
 * Makes the tripwire's owner quantum-safe (CAP-87). A fresh OpenZeppelin smart
 * account holds three Ed25519 governors and one ML-DSA-65 governor under the
 * v0.8.0 weighted-threshold policy: Ed25519 weighs 1, ML-DSA weighs 2, the
 * threshold is 4. Every owner action therefore needs the ML-DSA signature plus
 * two Ed25519 signatures; three Ed25519 keys alone reach only 3.
 *
 * The 2-of-3 account from `govern.ts` hands ownership over (transfer, then accept),
 * so no account rule is ever edited in place and no account can be locked.
 */
import { Address, Operation, StrKey, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { signerToScVal, type AuthDigestSigner } from "smart-account-kit";
import {
  expectFailure,
  explorer,
  loadKeys,
  read,
  readProofs,
  sc,
  server,
  submit,
  writeProofs,
  type TxProof,
} from "./lib/chain";
import {
  ACCOUNT_WASM,
  MLDSA_CONTEXT,
  MLDSA_VERIFIER,
  MLDSA_VERIFIER_WASM,
  WEIGHTED_POLICY,
  asAccount,
  ed25519,
  mlDsa,
  pqSeed,
} from "./lib/owner";

const ED_WEIGHT = 1;
const PQ_WEIGHT = 2;
const THRESHOLD = 4;

const proofs = readProofs();
if (!proofs?.governance?.account) throw new Error("run `bun run govern` first: this hands over from its 2-of-3 account");
const tripwire: string = proofs.contracts.tripwire;
const { admin, governor1, governor2, governor3 } = await loadKeys(["admin", "governor1", "governor2", "governor3"]);
const [g1, g2, g3] = [ed25519(governor1!), ed25519(governor2!), ed25519(governor3!)];
const pq = mlDsa(pqSeed());

const txs: TxProof[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);

/** Soroban host order for these keys: Vec[Symbol, Address, Bytes], compared element by element. */
function hostOrder(a: AuthDigestSigner, b: AuthDigestSigner): number {
  const parts = (s: AuthDigestSigner) => {
    const [verifier, key] = (s.signer as { tag: "External"; values: readonly [string, Uint8Array] }).values;
    return [StrKey.decodeContract(verifier), Buffer.from(key)];
  };
  const [pa, pb] = [parts(a), parts(b)];
  return Buffer.compare(pa[0]!, pb[0]!) || Buffer.compare(pa[1]!, pb[1]!);
}

const previous: string = proofs.governance.account;
const hybrid = proofs.governance.mlDsa ? previous : undefined;
let account = hybrid;
if (!account) {
  console.log("1. deploy the hybrid account: ML-DSA-65 (weight 2) + three Ed25519 (weight 1 each), threshold 4");
  const members = [g1, g2, g3, pq];
  const weights = [...members]
    .sort(hostOrder)
    .map((m) => new xdr.ScMapEntry({ key: signerToScVal(m.signer), val: xdr.ScVal.scvU32(m === pq ? PQ_WEIGHT : ED_WEIGHT) }));
  const params = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signer_weights"), val: xdr.ScVal.scvMap(weights) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("threshold"), val: xdr.ScVal.scvU32(THRESHOLD) }),
  ]);
  const created = keep(
    await submit(
      admin!,
      Operation.createCustomContract({
        address: new Address(admin!.publicKey()),
        wasmHash: Buffer.from(ACCOUNT_WASM, "hex"),
        salt: randomBytes(32),
        constructorArgs: [
          xdr.ScVal.scvVec(members.map((m) => signerToScVal(m.signer))),
          xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: new Address(WEIGHTED_POLICY).toScVal(), val: params })]),
        ],
      }),
      "deploy hybrid post-quantum account",
    ),
  );
  account = Address.fromScVal(created.returnValue!).toString();
  console.log(`  account ${account}`);

  console.log("2. the 2-of-3 account hands the tripwire over; the hybrid account accepts with ML-DSA + 2 Ed25519");
  const latest = (await server.getLatestLedger()).sequence;
  keep(
    await submit(
      admin!,
      await asAccount(admin!, previous, tripwire, "transfer_ownership", [sc.addr(account), sc.u32(latest + 1_000)], [g1, g2]),
      "transfer_ownership to hybrid account (2 of 3 Ed25519)",
    ),
  );
  keep(await submit(admin!, await asAccount(admin!, account, tripwire, "accept_ownership", [], [pq, g1, g2]), "accept_ownership (ML-DSA + 2 Ed25519)"));
}
console.log(`  owner ${String(await read(tripwire, "get_owner"))}`);

console.log("3. owner actions now need the ML-DSA key");
const hashHex = Buffer.from((await read(tripwire, "tag_hash")) as Uint8Array).toString("hex");
const args = [sc.bytes(hashHex), sc.str("0.0.0-pq-drill")];
const forged = mlDsa(pqSeed(), new TextEncoder().encode("forged-context"));
const attempts: [string, string, AuthDigestSigner[]][] = [
  ["all three Ed25519 governors, no ML-DSA", "#3213 NotAllowed from the weighted policy (weight 3 of 4)", [g1, g2, g3]],
  ["ML-DSA with one Ed25519 governor", "#3213 NotAllowed from the weighted policy (weight 3 of 4)", [pq, g1]],
  ["two Ed25519 governors with an ML-DSA signature under another context", "Error(Crypto, InvalidInput) from the ML-DSA verifier", [forged, g1, g2]],
];
const refusals: { label: string; expected: string; error: string; code?: number }[] = [];
for (const [label, expected, signers] of attempts) {
  refusals.push({ label, expected, ...(await expectFailure(admin!.publicKey(), await asAccount(admin!, account, tripwire, "propose_patch", args, signers))) });
  console.log(`  refused: ${label}: ${refusals.at(-1)!.error}`);
}
keep(await submit(admin!, await asAccount(admin!, account, tripwire, "propose_patch", args, [pq, g2, g3]), "propose_patch (ML-DSA + governors 2 and 3)"));
keep(await submit(admin!, await asAccount(admin!, account, tripwire, "cancel_patch", [], [pq, g1, g3]), "cancel_patch (ML-DSA + governors 1 and 3)"));
console.log(`  pending after cancel: ${JSON.stringify(await read(tripwire, "pending"))}`);

writeProofs({
  ...proofs,
  governance: {
    ...proofs.governance,
    account,
    previousAccounts: [...(proofs.governance.previousAccounts ?? []), previous].filter((a: string) => a !== account),
    thresholdPolicy: WEIGHTED_POLICY,
    threshold: THRESHOLD,
    rule: "ML-DSA-65 plus 2 of 3 Ed25519",
    signers: [governor1!.publicKey(), governor2!.publicKey(), governor3!.publicKey(), "ML-DSA-65"],
    weights: { ed25519: ED_WEIGHT, mlDsa65: PQ_WEIGHT },
    mlDsa: {
      parameterSet: "ML-DSA-65",
      verifier: MLDSA_VERIFIER,
      verifierWasm: MLDSA_VERIFIER_WASM,
      context: new TextDecoder().decode(MLDSA_CONTEXT),
      keyHash: Buffer.from((pq.signer as { values: readonly [string, Uint8Array] }).values[1]).toString("hex"),
      publicKey: Buffer.from(pq.publicKey).toString("hex"),
    },
    pqRanAt: new Date().toISOString(),
    pqRefusals: refusals,
  },
  transactions: [...proofs.transactions, ...txs],
});
console.log(`\naccount ${explorer("contract", account)}\nwrote proofs/testnet.json (${txs.length} txs, ${refusals.length} refusals)`);
