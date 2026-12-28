/**
 * Keyless verification of every claim in the README, against public testnet only.
 * Needs no secrets and sends nothing.
 *
 * Transactions: public RPC keeps 7 days, so each proof is checked against RPC,
 * then Horizon (full history: inclusion and success), and its stored envelope must
 * hash to the recorded tx hash. Events are decoded from the stored result meta.
 */
import { Address, Horizon, MuxedAccount, TransactionBuilder, humanizeEvents, rpc, xdr } from "@stellar/stellar-sdk";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PASSPHRASE, ROOT, explorer, read, readProofs, sc, server } from "./lib/chain";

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

async function checkTx(t: any) {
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

/** Event names of a stored transaction, decoded from its result meta. */
function eventNames(t: any): { names: string[]; events: ReturnType<typeof humanizeEvents> } {
  const meta = xdr.TransactionMeta.fromXDR(t.resultMetaXdr, "base64");
  if (meta.type !== "v4") throw new Error(`unexpected meta ${meta.type}`);
  const events = humanizeEvents(meta.v4.operations.flatMap((op) => op.events));
  return { names: events.map((e) => String(e.topics[0])), events };
}

console.log("\n== Transactions (RPC, else Horizon; stored envelope must hash to the tx hash)");
for (const t of proofs.transactions as any[]) await checkTx(t);

const claim = (proofs.transactions as any[]).find((t) => t.hash === proofs.demo?.claimTx);
if (claim) {
  console.log("\n== The claim tx: exploit, payout and freeze in one transaction");
  const { names, events } = eventNames(claim);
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

const zkPath = resolve(ROOT, "proofs/zk.json");
if (existsSync(zkPath)) {
  const z = JSON.parse(readFileSync(zkPath, "utf8"));
  const { tripwire: ztw, claimer, tokens } = z.contracts;
  console.log(`\n== Anonymous claim (ZK fleet in proofs/zk.json, tripwire ${ztw.slice(0, 8)}, claimer ${claimer.slice(0, 8)})`);
  for (const t of z.transactions as any[]) await checkTx(t);
  const claimTx = (z.transactions as any[]).find((t) => t.hash === z.zk.claimTx);
  if (!claimTx) check(false, "proofs/zk.json records the claim_anon transaction");
  else {
    const { names } = eventNames(claimTx);
    for (const want of ["anon_claimed", "claimed", "fleet_frozen"]) check(names.includes(want), `claim_anon emitted ${want}`, explorer("tx", claimTx.hash));
  }
  const st = (await read(ztw, "status")) as any;
  check(Array.isArray(st) && st[0] === "Frozen" && st[1]?.[0] === "Claimed" && String(st[1]?.[1]) === claimer, "ZK fleet frozen by the claimer", j(st));
  check(((await read(ztw, "versions")) as number[]).every((v) => v === 99), "every ZK pool runs the frozen build");
  check((await read(claimer, "is_spent", [sc.bytes(z.zk.nullifierHash)])) === true, "nullifier hash spent", z.zk.nullifierHash.slice(0, 12));
  check(String(await read(claimer, "tripwire")) === ztw, "claimer is bound to this tripwire");
  const paid = (await read(tokens.XLM, "balance", [sc.addr(z.zk.recipient)])) as bigint;
  check(paid >= BigInt(z.bounty) && z.zk.recipientExistedBefore === false, "bounty paid to a recipient that did not exist before the claim", `${z.zk.recipient.slice(0, 8)} holds ${Number(paid) / 1e7} XLM`);
  check(((await read(tokens.XLM, "balance", [sc.addr(claimer)])) as bigint) === 0n, "the claimer holds no funds");
  for (const run of (z.hunterRuns ?? []) as any[]) {
    console.log(`\n== Anonymous claim sent with \`bun run zk:claim\` (tripwire ${run.tripwire.slice(0, 8)}, claimer ${run.claimer.slice(0, 8)})`);
    await checkTx(run.claimTx);
    const rs = (await read(run.tripwire, "status")) as any;
    check(Array.isArray(rs) && rs[0] === "Frozen" && rs[1]?.[0] === "Claimed" && String(rs[1]?.[1]) === run.claimer, "fleet frozen by the claimer", j(rs));
    check((await read(run.claimer, "is_spent", [sc.bytes(run.nullifierHash)])) === true, "nullifier hash spent", run.nullifierHash.slice(0, 12));
    const got = (await read(tokens.XLM, "balance", [sc.addr(run.recipient)])) as bigint;
    check(got >= BigInt(z.bounty), "bounty reached the recipient", `${run.recipient.slice(0, 8)} holds ${Number(got) / 1e7} XLM`);
  }
  const exe = (await server.getContractInstance(claimer)).executable as any;
  const code = exe.type === "contractExecutableWasm" ? Buffer.from(exe.wasmHash.value as Uint8Array).toString("hex") : exe.type;
  check(code === z.wasm.claimer, "claimer runs the recorded Wasm", code.slice(0, 12));
}

const huntPath = resolve(ROOT, "proofs/zk-hunter.json");
if (existsSync(huntPath)) {
  const h = JSON.parse(readFileSync(huntPath, "utf8"));
  const { tripwire: htw, claimer: hcl, tokens: ht } = h.contracts;
  console.log(`\n== Hunter run with \`zk:hunter\` (proofs/zk-hunter.json, tripwire ${htw.slice(0, 8)}, claimer ${hcl.slice(0, 8)})`);
  for (const t of h.transactions as any[]) await checkTx(t);
  const hexe = (await server.getContractInstance(hcl)).executable as any;
  const hcode = hexe.type === "contractExecutableWasm" ? Buffer.from(hexe.wasmHash.value as Uint8Array).toString("hex") : hexe.type;
  const reviewed = existsSync(zkPath) ? JSON.parse(readFileSync(zkPath, "utf8")).wasm.claimer : h.wasm.claimer;
  check(hcode === h.wasm.claimer && hcode === reviewed, "claimer runs the reviewed Wasm", hcode.slice(0, 12));
  check(String(await read(hcl, "tripwire")) === htw, "claimer is bound to this tripwire");
  const run = (h.hunterRuns as any[] | undefined)?.at(-1);
  if (!run) check(false, "proofs/zk-hunter.json records a claim_anon");
  else {
    const tx = (label: string) => (h.transactions as any[]).find((t) => t.label === label);
    const source = (t: any) => (TransactionBuilder.fromXDR(t.envelopeXdr, PASSPHRASE) as any).source as string;
    const [commit, announce, upload, deploy] = ["commit note leaf", "announce wasm hash", "upload exploit wasm", "claimer deploys exploit"].map(tx);
    const steps = [commit, announce, upload, deploy, run.claimTx];
    check(steps.every(Boolean) && steps.every((t, i) => i === 0 || t.ledger > steps[i - 1].ledger), "commit, announce, upload, deploy and claim landed in that order", steps.map((t) => t?.ledger).join(" < "));
    check([announce, upload, deploy, run.claimTx].every((t) => t && source(t) === h.accounts.relayer) && commit && source(commit) !== h.accounts.relayer, "only the commit came from the hunter; the relayer sent the rest");
    const { names } = eventNames(run.claimTx);
    for (const want of ["anon_claimed", "claimed", "fleet_frozen"]) check(names.includes(want), `claim_anon emitted ${want}`, explorer("tx", run.claimTx.hash));
    const hs = (await read(htw, "status")) as any;
    check(Array.isArray(hs) && hs[0] === "Frozen" && hs[1]?.[0] === "Claimed" && String(hs[1]?.[1]) === hcl, "fleet frozen by the claimer", j(hs));
    check(((await read(htw, "versions")) as number[]).every((v) => v === 99), "every pool runs the frozen build");
    check((await read(hcl, "is_spent", [sc.bytes(run.nullifierHash)])) === true, "nullifier hash spent", run.nullifierHash.slice(0, 12));
    check(String(await read(hcl, "exploit_of", [sc.bytes(run.wasmHash)])) === run.exploit, "the claimer deployed the exploit", run.exploit.slice(0, 8));
    const got = (await read(ht.XLM, "balance", [sc.addr(run.recipient)])) as bigint;
    check(got >= BigInt(h.bounty) && run.recipientExistedBefore === false, "bounty paid to a recipient that did not exist before the claim", `${run.recipient.slice(0, 8)} holds ${Number(got) / 1e7} XLM`);
    check(((await read(ht.XLM, "balance", [sc.addr(hcl)])) as bigint) === 0n, "the claimer holds no funds");
  }
}

const webPath = resolve(ROOT, "proofs/zk-web.json");
if (existsSync(webPath)) {
  const w = JSON.parse(readFileSync(webPath, "utf8"));
  const { tripwire: wtw, claimer: wcl, tokens: wt } = w.contracts;
  console.log(`\n== Anonymous claim from the browser at /zk/claim (proofs/zk-web.json, tripwire ${wtw.slice(0, 8)}, claimer ${wcl.slice(0, 8)})`);
  for (const t of w.transactions as any[]) await checkTx(t);
  const wexe = (await server.getContractInstance(wcl)).executable as any;
  const wcode = wexe.type === "contractExecutableWasm" ? Buffer.from(wexe.wasmHash.value as Uint8Array).toString("hex") : wexe.type;
  const reviewed = existsSync(zkPath) ? JSON.parse(readFileSync(zkPath, "utf8")).wasm.claimer : w.wasm.claimer;
  check(wcode === w.wasm.claimer && wcode === reviewed, "claimer runs the reviewed Wasm", wcode.slice(0, 12));
  const run = w.webRun;
  const tx = (prefix: string) => (w.transactions as any[]).find((t) => t.label.startsWith(prefix));
  const source = (t: any) => (TransactionBuilder.fromXDR(t.envelopeXdr, PASSPHRASE) as any).source as string;
  const [commit, announce, upload, deploy, claimTx] = ["commit (hunter", "announce (relayer", "upload exploit", "claimer deploys", "claim_anon"].map(tx);
  const steps = [commit, announce, upload, deploy, claimTx];
  check(steps.every(Boolean) && steps.every((t, i) => i === 0 || t.ledger > steps[i - 1].ledger), "commit, announce, upload, deploy and claim landed in that order", steps.map((t) => t?.ledger).join(" < "));
  check(!!commit && source(commit) === w.accounts.hunter, "the commit was signed by the hunter's wallet", w.accounts.hunter.slice(0, 8));
  check([announce, upload, deploy, claimTx].every((t) => t && source(t) === w.accounts.relayer), "the relayer sent announce, upload, deploy and claim_anon");
  const { names } = eventNames(claimTx);
  for (const want of ["anon_claimed", "claimed", "fleet_frozen"]) check(names.includes(want), `claim_anon emitted ${want}`, explorer("tx", claimTx.hash));
  const ws = (await read(wtw, "status")) as any;
  check(Array.isArray(ws) && ws[0] === "Frozen" && ws[1]?.[0] === "Claimed" && String(ws[1]?.[1]) === wcl, "fleet frozen by the claimer", j(ws));
  check(((await read(wtw, "versions")) as number[]).every((v) => v === 99), "every pool runs the frozen build");
  check((await read(wcl, "is_spent", [sc.bytes(run.nullifierHash)])) === true, "nullifier hash spent", run.nullifierHash.slice(0, 12));
  const got = (await read(wt.XLM, "balance", [sc.addr(run.recipient)])) as bigint;
  check(got >= BigInt(w.bounty) && run.recipientExistedBefore === false, "bounty paid to a recipient made in the browser", `${run.recipient.slice(0, 8)} holds ${Number(got) / 1e7} XLM`);
  check(((await read(wt.XLM, "balance", [sc.addr(wcl)])) as bigint) === 0n, "the claimer holds no funds");
}

console.log(`\n${failed === 0 ? "ALL CHECKS PASSED" : `${failed} CHECK(S) FAILED`}`);
process.exit(failed === 0 ? 0 : 1);
