/**
 * Keyless verification of every claim in the README, against public testnet only.
 * Needs no secrets and sends nothing.
 *
 * Transactions: public RPC keeps 7 days, so each proof is checked against RPC,
 * then Horizon (full history: inclusion and success), and its stored envelope must
 * hash to the recorded tx hash. Events are decoded from the stored result meta.
 */
import { Address, Horizon, MuxedAccount, TransactionBuilder, humanizeEvents, rpc, xdr } from "@stellar/stellar-sdk";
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

const claim = (proofs.transactions as any[]).find((t) => t.hash === proofs.demo?.claimTx);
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
  if (proofs.demo?.payTo?.startsWith("M")) {
    const id = MuxedAccount.fromAddress(proofs.demo.payTo, "0").id();
    const muxed = events.some((e) => String(e.topics[0]) === "transfer" && String((e.data as any)?.to_muxed_id) === id);
    check(muxed, `bounty paid to M address (claim_to, CAP-84)`, `to_muxed_id ${id}`);
  }
}

console.log("\n== SEP-58: the deployed Wasm records its reproducible build");
const release = proofs.release;
const metaOf = (id: string) => {
  // The CLI's Wasm download from public RPC fails now and then; retry before calling it unreadable.
  let r = Bun.spawnSync(["true"]);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) Bun.sleepSync(2000 * attempt);
    r = Bun.spawnSync(["stellar", "contract", "info", "meta", "--id", id, "--network", "testnet", "--output", "json"], { stdout: "pipe", stderr: "pipe" });
    if (r.exitCode === 0) break;
  }
  if (r.exitCode !== 0) return null;
  const out: Record<string, string[]> = {};
  for (const e of JSON.parse(r.stdout.toString()) as any[]) {
    const { key, val } = e.sc_meta_v0 ?? {};
    if (key) (out[key] ??= []).push(val);
  }
  return out;
};
if (!release) check(false, "proofs file has a SEP-58 release", "deployment predates it");
else {
  for (const [label, id] of [["tripwire", proofs.contracts.tripwire], ["decoy pool", proofs.contracts.decoy]] as const) {
    const m = metaOf(id);
    const ok = !!m && m.bldimg?.[0] === release.image && m.source_sha256?.[0] === release.sha256 && !!m.bldopt?.includes("--locked");
    check(ok, `${label} meta: pinned image, --locked, source ${release.sha256.slice(0, 12)}`, m ? `${m.bldopt?.join(" ")}` : "meta unreadable");
  }
}

console.log("\n== Fleet identity: every pool runs ExternalRef(tripwire, tag)");
const { tripwire, decoy, production } = proofs.contracts;
const tagHash = (await read(tripwire, "tag_hash")) as Buffer;
for (const pool of [decoy, ...production]) {
  const inst = await server.getContractInstance(pool);
  const entry = await server.getContractData(pool, xdr.ScVal.scvLedgerKeyContractInstance());
  const exe = inst.executable;
  const ref = exe.type === "contractExecutableExternalRef" ? exe.externalRef : null;
  const isRef = ref !== null;
  const owner = ref ? Address.fromScAddress(ref.executableOwner).toString() : null;
  const tag = ref ? ref.tag.toString() : null;
  const resolved = ref ? Buffer.from(await server.getExternalRefWasmHash(ref)).toString("hex") : null;
  check(
    isRef && owner === tripwire && tag === proofs.tag.name && resolved === Buffer.from(tagHash).toString("hex"),
    `${pool === decoy ? "decoy" : "pool"} ${pool.slice(0, 8)}`,
    `ExternalRef(${String(owner).slice(0, 8)}, ${tag}) -> ${resolved?.slice(0, 12)}  live until ledger ${entry.liveUntilLedgerSeq}`,
  );
}

console.log("\n== Current state");
const status = await read(tripwire, "status");
const versions = (await read(tripwire, "versions")) as number[];
console.log(`      status ${j(status)}  versions ${j(versions)}  tag hash ${Buffer.from(tagHash).toString("hex").slice(0, 12)}`);
check((await read(tripwire, "identical")) === true, "every member resolves to the tag hash");
if (Array.isArray(status) && status[0] === "Frozen") {
  check(versions.every((v) => v === 99), "every pool runs the frozen build");
  check(Buffer.from(tagHash).toString("hex") === proofs.wasm.pool_frozen, "tag points at pool-frozen", proofs.wasm.pool_frozen.slice(0, 12));
}

if (proofs.demo?.refusals) {
  console.log("\n== Refusals recorded by the demo (simulation errors; failing txs cannot be submitted)");
  for (const r of proofs.demo.refusals) {
    check(r.error.includes(`${r.expected.split(" ")[0]})`), r.label, r.expected);
  }
}

console.log("\n== Stellar Registry gate");
if (proofs.lifecycle) {
  const { publishedVersion, patchedHash } = proofs.lifecycle;
  const published = await read(proofs.contracts.registry, "fetch_hash", [sc.str(proofs.registryName), sc.str(publishedVersion)]);
  check(
    Buffer.from(published as Uint8Array).toString("hex") === patchedHash,
    `Registry publishes ${proofs.registryName}@${publishedVersion} = the hash apply_patch installed`,
    patchedHash.slice(0, 12),
  );
} else {
  console.log("      no patch applied yet: run `bun run patch`");
}

if (proofs.breachDrill) {
  const d = proofs.breachDrill;
  console.log("\n== Breach drill: a thief skips the bounty, the public keeper freezes the fleet");
  const st = await read(d.tripwire, "status");
  check(Array.isArray(st) && st[0] === "Frozen" && st[1]?.[0] === "Breach", "drill fleet frozen by trip_breach", j(st));
  check(d.ledgersToFreeze <= 5, `frozen ${d.ledgersToFreeze} ledgers after the drain`);
}

if (proofs.governance) {
  const g = proofs.governance;
  console.log(`\n== Governance: the tripwire's owner is an OpenZeppelin smart account (${g.rule ?? `${g.threshold} of ${g.signers.length}`})`);
  const owner = String(await read(tripwire, "get_owner"));
  check(owner === g.account, "owner is the smart account", owner);
  const inst = await server.getContractInstance(g.account);
  const exe = inst.executable;
  const code = exe.type === "contractExecutableWasm" ? Buffer.from((exe.wasmHash as any).value as Uint8Array).toString("hex") : exe.type;
  check(code === g.accountWasm, "account runs OpenZeppelin stellar-accounts v0.8.0", code.slice(0, 12));
  const rule = (await read(g.account, "get_context_rule", [sc.u32(0)])) as any;
  const signers: any[] = rule?.signers ?? [];
  const threshold = Number(await read(g.thresholdPolicy, "get_threshold", [sc.u32(0), sc.addr(g.account)]));
  check(signers.length === g.signers.length && threshold === g.threshold, `default rule: ${signers.length} signers, threshold ${threshold}, policy ${g.thresholdPolicy.slice(0, 8)}`);
  if (g.mlDsa) {
    const pq = signers.find((x) => x?.[0] === "External" && String(x[1]) === g.mlDsa.verifier);
    const keyHash = pq ? Buffer.from(pq[2]).toString("hex") : "none";
    check(keyHash === g.mlDsa.keyHash, `ML-DSA-65 signer on the rule (CAP-87), verifier ${g.mlDsa.verifier.slice(0, 8)}`, `sha256(pk) ${keyHash.slice(0, 12)}`);
    const vinst = await server.getContractInstance(g.mlDsa.verifier);
    const vexe = vinst.executable as any;
    const vcode = Buffer.from(vexe.wasmHash.value as Uint8Array).toString("hex");
    check(vcode === g.mlDsa.verifierWasm, "ML-DSA verifier runs the reviewed Wasm", vcode.slice(0, 12));
  }
  for (const r of [...(g.refusals ?? []), ...(g.pqRefusals ?? [])]) check(!!r.error, `${r.label} refused`, r.expected);
}

console.log(`\n${failed === 0 ? "ALL CHECKS PASSED" : `${failed} CHECK(S) FAILED`}`);
process.exit(failed === 0 ? 0 : 1);
