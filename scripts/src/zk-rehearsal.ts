/**
 * A separate throwaway fleet for anonymous claims, then the whole ZK flow on testnet:
 * fleet on pool-v1, claimer deploy, note commits, announcement, exploit deploy by the
 * claimer, bb proof, and claim_anon sent by a relayer that pays the fee. The bounty goes
 * to a fresh G address that has never transacted (the XLM SAC creates the account).
 *
 * Writes only proofs/zk.json and uses only the keys in .decoy-zk-keys.json; the main
 * fleet, the rehearsal fleet and their proofs are never touched. Every deploy, upload
 * and claim is simulated first and its cost logged and recorded. Relayed claimer calls
 * are refused if their simulation asks for any signature.
 *
 *   bun run zk:rehearsal                   the whole flow, into proofs/zk.json
 *   bun run zk:hunter-fleet                (--no-claim) armed fleet, claimer and two filler
 *                                          leaves, then stops; into proofs/zk-hunter.json
 *   bun run zk:hunter-fund <exploit C..>   (--fund) the zk admin gives that exploit the
 *                                          decoy's reserves, recorded in proofs/zk-hunter.json
 */
import { Address, Asset, Keypair, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  KEYS,
  PASSPHRASE,
  PROOFS,
  ROOT,
  RPC_URL,
  ensureSac,
  ensureUploaded,
  explorer,
  firstDepositShares,
  invoke,
  loadKeys,
  read,
  readProofs,
  sc,
  server,
  submit,
  wasmHash,
  writeProofs,
  type TxProof,
} from "./lib/chain";
import {
  CLAIMER_WASM,
  claimOp,
  envelopeSize,
  feeCharged,
  measureAndSubmit,
  newNote,
  prove,
  randomField,
  relayerGuard,
  saveNote,
  type Measured,
} from "./lib/zk";

const mode = process.argv.includes("--no-claim") ? "no-claim" : process.argv.includes("--fund") ? "fund" : "full";
// The hunter fleet never shares a file with the recorded rehearsal in proofs/zk.json.
const wantProofs = mode === "full" ? "zk.json" : "zk-hunter.json";
if (basename(PROOFS) !== wantProofs) throw new Error(`PROOFS_PATH must point at proofs/${wantProofs} for this mode, not ${PROOFS}`);
if (basename(KEYS) !== ".decoy-zk-keys.json") throw new Error(`KEYS_PATH must point at .decoy-zk-keys.json, not ${KEYS}`);
if (mode === "no-claim" && existsSync(PROOFS)) throw new Error(`${PROOFS} exists: refusing to overwrite a recorded hunter fleet`);

const REGISTRY = "CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S";
const TAG = "decoy-pool";
const FLEET = 3;
const BOUNTY = 100_0000000n;
const UNIT = 10_000_000n;
const DECOY = { a: 1_000n * UNIT, b: 2_000n * UNIT };
const PROD_MULT = 10n;
const NOTE_FILE = resolve(ROOT, ".decoy-zk-rehearsal-note.json");

const txs: TxProof[] = [];
const costs: (Measured & { hash: string; feeChargedStroops: string })[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);
async function measured(source: Keypair, op: Parameters<typeof submit>[1], label: string, guard?: Parameters<typeof submit>[3]) {
  const r = await measureAndSubmit(source, op, label, guard);
  keep(r);
  costs.push({ ...r.measured, hash: r.proof.hash, feeChargedStroops: feeCharged(r.proof) });
  return r;
}
async function nextLedger(after: number) {
  for (;;) {
    if ((await server.getLatestLedger()).sequence > after) return;
    await Bun.sleep(1_500);
  }
}

const { admin, hunter, relayer } = await loadKeys(["admin", "hunter", "relayer"]);
console.log(`zk admin ${admin!.publicKey()}\nhunter   ${hunter!.publicKey()}\nrelayer  ${relayer!.publicKey()}`);

/** Gives `exploit` the decoy's reserves in the fleet's test assets; the reference exploit deposits them. */
async function fundExploit(decoy: string, tokens: { ZKA: string; ZKB: string }, exploit: string) {
  const [ra, rb] = (await read(decoy, "state")) as bigint[];
  keep(await submit(admin!, invoke(tokens.ZKA, "transfer", [sc.addr(admin!.publicKey()), sc.addr(exploit), sc.i128(ra!)]), "fund exploit ZKA"));
  keep(await submit(admin!, invoke(tokens.ZKB, "transfer", [sc.addr(admin!.publicKey()), sc.addr(exploit), sc.i128(rb!)]), "fund exploit ZKB"));
}

if (mode === "fund") {
  const exploit = process.argv[process.argv.indexOf("--fund") + 1];
  const p = readProofs();
  if (!p?.contracts?.claimer) throw new Error(`${PROOFS} has no hunter fleet: run zk:hunter-fleet first`);
  if (!exploit?.startsWith("C")) throw new Error("usage: --fund <exploit contract id>");
  // Only an exploit this fleet's claimer deployed: the admin funds nothing else.
  const inst = await server.getContractInstance(exploit);
  const exe = inst.executable;
  const code = exe.type === "contractExecutableWasm" ? Buffer.from((exe.wasmHash as any).value as Uint8Array).toString("hex") : "";
  if (String(await read(p.contracts.claimer, "exploit_of", [sc.bytes(code)])) !== exploit) throw new Error(`${exploit} was not deployed by claimer ${p.contracts.claimer}`);
  await fundExploit(p.contracts.decoy, p.contracts.tokens, exploit);
  writeProofs({ ...p, transactions: [...p.transactions, ...txs] });
  console.log(`funded ${exploit}; recorded in proofs/${basename(PROOFS)}`);
  process.exit(0);
}

console.log("1. Wasm already on chain: the SEP-58 release builds and the reference exploit");
const release = JSON.parse(readFileSync(join(ROOT, "proofs", "source", "release.json"), "utf8"));
const hashes = { tripwire: release.wasm.tripwire, pool_v1: release.wasm.pool_v1, pool_frozen: release.wasm.pool_frozen };
const fixtureExploit = Buffer.from(readFileSync(resolve(ROOT, "zk/anon_claim_contract/fixtures/exploit.wasm")));
const exploitHash = new Bun.CryptoHasher("sha256").update(fixtureExploit).digest("hex");
// The hunter brings their own exploit, so only the full run needs the reference one.
if (mode === "full" && wasmHash("exploit_demo") !== exploitHash) throw new Error("contracts/target exploit_demo differs from the proof fixture's exploit");
for (const [name, h] of Object.entries(mode === "full" ? { ...hashes, exploit_demo: exploitHash } : hashes)) {
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, "hex") }));
  const live = (await server.getLedgerEntries(key)).entries.length > 0;
  if (!live && name !== "exploit_demo") throw new Error(`${name} ${h} is not on chain`);
  if (!live) await ensureUploaded(admin!, "exploit_demo");
  console.log(`  ${name} ${h.slice(0, 12)} on chain`);
}

console.log("2. test assets issued by the zk admin, XLM bounty");
const dca = await ensureSac(admin!, "ZKA");
const dcb = await ensureSac(admin!, "ZKB");
const xlm = Asset.native().contractId(PASSPHRASE);

console.log("3. tripwire and fleet on pool-v1");
const tw = await measured(
  admin!,
  Operation.createCustomContract({
    address: new Address(admin!.publicKey()),
    wasmHash: Buffer.from(hashes.tripwire, "hex"),
    salt: randomBytes(32),
    constructorArgs: [
      sc.addr(admin!.publicKey()),
      sc.str(TAG),
      sc.bytes(hashes.pool_v1),
      sc.bytes(hashes.pool_frozen),
      sc.addr(xlm),
      sc.i128(BOUNTY),
      sc.u64(120n),
      sc.addr(REGISTRY),
      sc.str(TAG),
    ],
  }),
  "deploy tripwire",
);
const tripwire = scValToNative(tw.returnValue!) as string;
const fleetTx = keep(
  await submit(
    admin!,
    invoke(tripwire, "deploy_fleet", [sc.u32(FLEET), sc.vec([sc.addr(dca), sc.addr(dcb)]), sc.bytes(randomBytes(32).toString("hex"))]),
    "deploy_fleet",
  ),
);
const fleet = scValToNative(fleetTx.returnValue!) as string[];
keep(await submit(admin!, invoke(xlm, "transfer", [sc.addr(admin!.publicKey()), sc.addr(tripwire), sc.i128(BOUNTY)]), "fund bounty"));
for (const [i, pool] of fleet.entries()) {
  const m = i === 0 ? 1n : PROD_MULT;
  keep(
    await submit(
      admin!,
      invoke(pool, "deposit", [
        sc.addr(admin!.publicKey()),
        sc.i128(DECOY.a * m),
        sc.i128(DECOY.b * m),
        sc.i128(firstDepositShares(DECOY.a * m, DECOY.b * m)),
      ]),
      `seed ${i === 0 ? "decoy" : `pool ${i}`}`,
    ),
  );
  keep(await submit(admin!, invoke(tripwire, "poke", [sc.addr(pool)]), `poke ${i}`));
}

console.log("4. claimer: upload, then deploy for this tripwire (the circuit's vk is compiled in)");
const claimerWasm = readFileSync(CLAIMER_WASM);
const claimerHash = new Bun.CryptoHasher("sha256").update(claimerWasm).digest("hex");
if (mode === "no-claim") {
  const reviewed = JSON.parse(readFileSync(resolve(ROOT, "proofs/zk.json"), "utf8")).wasm.claimer;
  if (claimerHash !== reviewed) throw new Error(`claimer build ${claimerHash.slice(0, 12)} is not the reviewed ${reviewed.slice(0, 12)} in proofs/zk.json`);
}
await measured(relayer!, Operation.uploadContractWasm({ wasm: claimerWasm }), "upload claimer wasm");
const cd = await measured(
  relayer!,
  Operation.createCustomContract({
    address: new Address(relayer!.publicKey()),
    wasmHash: Buffer.from(claimerHash, "hex"),
    salt: randomBytes(32),
    constructorArgs: [sc.addr(tripwire)],
  }),
  "deploy claimer",
);
const claimer = scValToNative(cd.returnValue!) as string;
const claimerDeployLedger = cd.proof.ledger;

if (mode === "no-claim") {
  console.log("5. two filler leaves; the hunter commits theirs with zk:hunter commit");
  for (const i of [0, 1]) keep(await submit(admin!, invoke(claimer, "commit", [sc.bytes(randomField())]), `commit filler leaf ${i}`));
  writeProofs({
    network: "testnet",
    rpcUrl: RPC_URL,
    generatedAt: new Date().toISOString(),
    contracts: { tripwire, decoy: fleet[0], production: fleet.slice(1), tokens: { ZKA: dca, ZKB: dcb, XLM: xlm }, registry: REGISTRY, claimer },
    claimerDeployLedger,
    tag: { owner: tripwire, name: TAG },
    wasm: { ...hashes, claimer: claimerHash },
    bounty: BOUNTY.toString(),
    accounts: { admin: admin!.publicKey(), relayer: relayer!.publicKey() },
    costs,
    transactions: txs,
  });
  console.log(`\narmed: tripwire ${tripwire}\nclaimer ${claimer} (deployed at ledger ${claimerDeployLedger})\nwrote proofs/${basename(PROOFS)}`);
  process.exit(0);
}

console.log("5. notes: two other leaves around the hunter's, so the proof hides which one is ours");
const note = newNote(exploitHash);
saveNote(note, NOTE_FILE);
const decoyLeaf = () => sc.bytes(randomField());
keep(await submit(admin!, invoke(claimer, "commit", [decoyLeaf()]), "commit other leaf 0"));
const hc = await measured(hunter!, invoke(claimer, "commit", [sc.bytes(note.leaf)]), "commit hunter note");
keep(await submit(admin!, invoke(claimer, "commit", [decoyLeaf()]), "commit other leaf 2"));

console.log("6. relayer announces the Wasm hash; the claimer commits to the tripwire as hunter");
const latestCommit = txs[txs.length - 1]!.ledger;
await nextLedger(latestCommit);
const relayed = (label: string) => relayerGuard(claimer, relayer!.publicKey(), label);
const an = await measured(relayer!, invoke(claimer, "announce", [sc.bytes(exploitHash)]), "announce wasm hash", relayed("announce"));
const exploit = scValToNative(an.returnValue!) as string;

console.log("7. claimer deploys the exploit; it is funded with the decoy's reserves");
await measured(relayer!, invoke(claimer, "deploy_exploit", [sc.bytes(exploitHash)]), "claimer deploys exploit", relayed("deploy_exploit"));
await fundExploit(fleet[0]!, { ZKA: dca, ZKB: dcb }, exploit);

console.log("8. bb proof for a fresh recipient, then claim_anon from the relayer");
const fresh = Keypair.random();
// The recipient's key, so the bounty can be spent later; gitignored, one file per run.
writeFileSync(resolve(ROOT, `.decoy-zk-recipient-${fresh.publicKey().slice(0, 8)}.json`), JSON.stringify({ secret: fresh.secret() }) + "\n", { mode: 0o600 });
const recipient = fresh.publicKey();
const recipientBefore = await server.getAccount(recipient).then(() => true).catch(() => false);
if (recipientBefore) throw new Error("the fresh recipient already exists");
await nextLedger(an.proof.ledger);
const t0 = performance.now();
const c = await prove({ claimer, tripwire, recipient, note, fromLedger: claimerDeployLedger });
const proveMs = Math.round(performance.now() - t0);
console.log(`  proof ${c.proof.length} B for leaf ${c.index} of ${c.anonymitySet} (${proveMs} ms with witness)`);
const claim = await measured(relayer!, claimOp(claimer, c, recipient, exploitHash), "claim_anon", relayed("claim_anon"));

console.log("9. confirm on chain");
const got = await server.getTransaction(claim.proof.hash);
const status = await read(tripwire, "status");
const versions = await read(tripwire, "versions");
const spent = await read(claimer, "is_spent", [sc.bytes(c.nullifierHash)]);
const paid = (await read(xlm, "balance", [sc.addr(recipient)])) as bigint;
console.log(`  getTransaction ${got.status}\n  status ${JSON.stringify(status)}  versions ${JSON.stringify(versions)}`);
console.log(`  recipient ${recipient} holds ${Number(paid) / 1e7} XLM; nullifier spent ${spent}`);
if (got.status !== "SUCCESS" || !spent || paid !== BOUNTY) throw new Error("claim did not land as expected");

writeProofs({
  network: "testnet",
  rpcUrl: RPC_URL,
  generatedAt: new Date().toISOString(),
  contracts: { tripwire, decoy: fleet[0], production: fleet.slice(1), tokens: { ZKA: dca, ZKB: dcb, XLM: xlm }, registry: REGISTRY, claimer, exploit },
  claimerDeployLedger,
  tag: { owner: tripwire, name: TAG },
  wasm: { ...hashes, exploit_demo: exploitHash, claimer: claimerHash },
  bounty: BOUNTY.toString(),
  accounts: { admin: admin!.publicKey(), hunter: hunter!.publicKey(), relayer: relayer!.publicKey() },
  zk: {
    claimTx: claim.proof.hash,
    hunterCommitTx: hc.proof.hash,
    announceTx: an.proof.hash,
    recipient,
    recipientExistedBefore: recipientBefore,
    root: c.root,
    nullifierHash: c.nullifierHash,
    leafIndex: c.index,
    anonymitySet: c.anonymitySet,
    proofBytes: c.proof.length,
    claimEnvelopeBytes: envelopeSize(claim.proof),
    proveMs,
    toolchain: { nargo: "1.0.0", bb: "6.1.0", verifier: "ultrahonk_soroban_verifier 0.2.0-beta.1" },
  },
  costs,
  transactions: txs,
});
console.log(`\nclaim ${explorer("tx", claim.proof.hash)}\nclaimer ${claimer}  tripwire ${tripwire}\nwrote proofs/zk.json`);
