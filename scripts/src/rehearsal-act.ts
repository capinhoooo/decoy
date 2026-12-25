/**
 * Scenes on the rehearsal fleet (proofs/rehearsal.json only), for the demo video:
 *   thief     a thief skips the bounty and drains a production pool directly;
 *             the fleet is then breached, and anyone can trip_breach it.
 *   lp-exit   on a frozen fleet, the LP withdraws (allowed) and a swap is refused (#1000).
 *   refusals  a greedy exploit is refused (#5), a copier is refused (#13, #18), the hunter who committed first wins.
 *   fund <C>  give a hunter's exploit the decoy's reserves, which the reference exploit deposits.
 */
import { Address, Operation, StrKey } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import {
  PROOFS,
  contractIdFor,
  ensureUploaded,
  expectFailure,
  explorer,
  invoke,
  loadKeys,
  read,
  readProofs,
  sc,
  server,
  submit,
  wasmHash,
} from "./lib/chain";

if (basename(PROOFS) !== "rehearsal.json") throw new Error("rehearsal fleet only: set PROOFS_PATH=../proofs/rehearsal.json");
const p = readProofs();
const { tripwire, production, tokens } = p.contracts;
const { admin } = await loadKeys(["admin"]);
const me = admin!.publicKey();
const fmt = (s: bigint[]) => `${Number(s[0]!) / 1e7} / ${Number(s[1]!) / 1e7}`;
const step = (s: string) => console.log(`\n▶ ${s}`);

const scene = process.argv[2];
if (scene === "thief") {
  const pool: string = production[0];
  step(`Production pool ${pool.slice(0, 6)}… before: reserves ${fmt((await read(pool, "state")) as bigint[])}`);
  step("A thief deploys the exploit and drains the production pool directly, skipping the bounty");
  const salt = randomBytes(32);
  const ex = contractIdFor(me, salt);
  await submit(admin!, Operation.createCustomContract({ address: new Address(me), wasmHash: Buffer.from(await ensureUploaded(admin!, "exploit_demo"), "hex"), salt, constructorArgs: [] }), "deploy thief exploit");
  const [ra, rb] = (await read(pool, "state")) as bigint[];
  await submit(admin!, invoke(tokens.DCA, "transfer", [sc.addr(me), sc.addr(ex), sc.i128(ra!)]), "fund thief DCA");
  await submit(admin!, invoke(tokens.DCB, "transfer", [sc.addr(me), sc.addr(ex), sc.i128(rb!)]), "fund thief DCB");
  const r = await submit(admin!, invoke(ex, "run", [sc.addr(pool)]), "thief drains production");
  console.log(`  ${explorer("tx", r.proof.hash)}`);
  step(`Production pool after: reserves ${fmt((await read(pool, "state")) as bigint[])}`);
  step(`Tripwire status: ${JSON.stringify(await read(tripwire, "status"))}  breached: ${await read(tripwire, "is_breached", [sc.addr(pool)])}`);
  console.log("  The fleet is still armed: anyone can now call trip_breach on that pool and freeze every copy.");
} else if (scene === "lp-exit") {
  const pool: string = production[1];
  step(`Tripwire status: ${JSON.stringify(await read(tripwire, "status"))}`);
  const shares = (await read(pool, "shares", [sc.addr(me)])) as bigint;
  step(`The LP withdraws 10% of its shares from a frozen pool (${pool.slice(0, 6)}…)`);
  const w = await submit(admin!, invoke(pool, "withdraw", [sc.addr(me), sc.i128(shares / 10n)]), "LP withdraw (frozen pool)");
  console.log(`  ${explorer("tx", w.proof.hash)}`);
  step("A swap on the same frozen pool");
  const s = await expectFailure(me, invoke(pool, "swap", [sc.addr(me), sc.bool(true), sc.i128(1_0000000n), sc.i128(0n)]));
  console.log(`  refused: #${s.code} ${s.code === 1000 ? "EnforcedPause" : ""}  (${s.error})`);
  const d = await expectFailure(me, invoke(pool, "deposit", [sc.addr(me), sc.i128(1_0000000n), sc.i128(2_0000000n), sc.i128(0n)]));
  console.log(`  deposit refused: #${d.code} ${d.code === 1000 ? "EnforcedPause" : ""}`);
} else if (scene === "refusals") {
  const { hunter, thief } = await loadKeys(["hunter", "thief"]);
  const waitLedger = async () => {
    const start = (await server.getLatestLedger()).sequence;
    while ((await server.getLatestLedger()).sequence <= start) await Bun.sleep(1_000);
  };
  const commit = async (who: typeof admin, exploit: string, wasm: string, salt: string, label: string) => {
    const c = (await read(tripwire, "commitment_of", [sc.addr(who!.publicKey()), sc.addr(exploit), sc.bytes(salt)])) as Buffer;
    await submit(who!, invoke(tripwire, "commit", [sc.addr(who!.publicKey()), sc.bytes(Buffer.from(c).toString("hex")), sc.bytes(wasmHash(wasm))]), label);
  };
  const deploy = async (wasm: string, args: any[], salt: Buffer, label: string) =>
    submit(hunter!, Operation.createCustomContract({ address: new Address(hunter!.publicKey()), wasmHash: Buffer.from(await ensureUploaded(hunter!, wasm), "hex"), salt, constructorArgs: args }), label);
  const fundLike = async (target: string, pool: string, label: string) => {
    const [ra, rb] = (await read(pool, "state")) as bigint[];
    await submit(admin!, invoke(tokens.DCA, "transfer", [sc.addr(me), sc.addr(target), sc.i128(ra!)]), `${label} DCA`);
    await submit(admin!, invoke(tokens.DCB, "transfer", [sc.addr(me), sc.addr(target), sc.i128(rb!)]), `${label} DCB`);
  };
  const claimOp = (who: string, exploit: string, salt: string) => invoke(tripwire, "claim", [sc.addr(who), sc.addr(exploit), sc.bytes(salt)]);
  const refused = (r: { code?: number; error: string }, name: string) => console.log(`  refused: #${r.code} ${name}  (${r.error.replace("HostError: ", "")})`);

  step(`Fleet ${JSON.stringify(await read(tripwire, "status"))}. 1. A greedy exploit drains the decoy AND production pool ${production[0].slice(0, 6)}…`);
  const gSalt = randomBytes(32), greedy = contractIdFor(hunter!.publicKey(), gSalt), gReveal = randomBytes(32).toString("hex");
  await commit(hunter, greedy, "exploit_greedy", gReveal, "commit (greedy)");
  await deploy("exploit_greedy", [sc.addr(production[0])], gSalt, "deploy greedy exploit");
  await fundLike(greedy, production[0], "fund greedy");
  await waitLedger();
  refused(await expectFailure(hunter!.publicKey(), claimOp(hunter!.publicKey(), greedy, gReveal)), "GreedyExploit: production must not move");

  step("2. The hunter commits to an honest exploit before it exists on chain, then deploys it");
  const xSalt = randomBytes(32), exploit = contractIdFor(hunter!.publicKey(), xSalt), reveal = randomBytes(32).toString("hex");
  await commit(hunter, exploit, "exploit_demo", reveal, "commit (hunter)");
  await deploy("exploit_demo", [], xSalt, "deploy exploit");
  await fundLike(exploit, p.contracts.decoy, "fund exploit");

  step("3. A copier sees the exploit and the salt and tries to claim it");
  refused(await expectFailure(thief!.publicKey(), claimOp(thief!.publicKey(), exploit, reveal)), "NoCommit");
  await commit(thief, exploit, "exploit_demo", reveal, "commit (copier, too late)");
  await waitLedger();
  refused(await expectFailure(thief!.publicKey(), claimOp(thief!.publicKey(), exploit, reveal)), "NotFirstCommit: the hunter committed first");

  step("4. The hunter who committed first claims");
  const r = await submit(hunter!, claimOp(hunter!.publicKey(), exploit, reveal), "claim (hunter)");
  console.log(`  ${explorer("tx", r.proof.hash)}`);
  step(`Tripwire status: ${JSON.stringify(await read(tripwire, "status"))}`);
} else if (scene === "fund") {
  const ex = process.argv[3];
  if (!ex || !StrKey.isValidContract(ex)) throw new Error("usage: rehearsal-act.ts fund <exploit C..>");
  const [ra, rb] = (await read(p.contracts.decoy, "state")) as bigint[];
  await submit(admin!, invoke(tokens.DCA, "transfer", [sc.addr(me), sc.addr(ex), sc.i128(ra!)]), "fund exploit DCA");
  await submit(admin!, invoke(tokens.DCB, "transfer", [sc.addr(me), sc.addr(ex), sc.i128(rb!)]), "fund exploit DCB");
  step(`exploit ${ex.slice(0, 6)}… holds ${fmt([ra!, rb!])}`);
} else {
  throw new Error("usage: rehearsal-act.ts thief | lp-exit | refusals | fund <exploit>");
}
