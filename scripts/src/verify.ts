/**
 * Keyless verification of every claim in the README, against public testnet only.
 * Needs no secrets and sends nothing.
 *
 * Transactions: public RPC keeps 7 days, so each proof is checked against RPC,
 * then Horizon (full history: inclusion and success), and its stored envelope must
 * hash to the recorded tx hash. Events are decoded from the stored result meta.
 */
import { Address, Horizon, TransactionBuilder, humanizeEvents, rpc, xdr } from "@stellar/stellar-sdk";
import { PASSPHRASE, explorer, read, readProofs, sc, server } from "./lib/chain";

const HORIZON = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const horizon = new Horizon.Server(HORIZON);
const proofs = readProofs();
if (!proofs) throw new Error("proofs/testnet.json is missing: run `bun run demo` first");

let failed = 0;
function check(ok: boolean, label: string, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
}
const j = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : Buffer.isBuffer(x) ? x.toString("hex") : x));

console.log("\n== Transactions (RPC, else Horizon; stored envelope must hash to the tx hash)");
for (const t of proofs.transactions as any[]) {
  const envHash = Buffer.from(TransactionBuilder.fromXDR(t.envelopeXdr, PASSPHRASE).hash()).toString("hex");
  let source = "rpc";
  let ok = false;
  const r = await server.getTransaction(t.hash).catch(() => null);
  if (r && r.status === rpc.Api.GetTransactionStatus.SUCCESS) ok = true;
  else {
    source = "horizon";
    const h = await horizon.transactions().transaction(t.hash).call().catch(() => null);
    ok = !!h?.successful && h.ledger === t.ledger;
  }
  check(ok && envHash === t.hash, t.label, `${source} ledger ${t.ledger}`);
}

const claim = (proofs.transactions as any[]).find((t) => t.label === "claim");
if (claim) {
  console.log("\n== The claim tx: exploit, payout and freeze in one transaction");
  const meta = xdr.TransactionMeta.fromXDR(claim.resultMetaXdr, "base64");
  if (meta.type !== "v4") throw new Error(`unexpected meta ${meta.type}`);
  const events = humanizeEvents(meta.v4.operations.flatMap((op) => op.events));
  const names = events.map((e) => String(e.topics[0]));
  for (const want of ["fleet_frozen", "claimed"]) {
    check(names.includes(want), `event ${want} emitted by tripwire`, explorer("tx", claim.hash));
  }
  check(names.filter((n) => n === "transfer").length >= 3, "token transfers: drain to exploit + bounty to hunter");
}

