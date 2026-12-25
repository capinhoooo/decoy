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
import { Account, Address, MuxedAccount, Operation } from "@stellar/stellar-sdk";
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

console.log("4. THE HACK IS THE OFF SWITCH: one tx drains the decoy, pays the hunter, freezes the fleet");
await waitLedgers(1);
const before = await Promise.all([decoy, ...production].map((p) => read(p, "state")));
// Paid to an M address (CAP-84 claim_to), the shape of an exchange deposit address.
const payTo = new MuxedAccount(new Account(hunter.publicKey(), "0"), "2026").accountId();
const claim = keep(
  await submit(
    hunter,
    invoke(tripwire, "claim_to", [sc.addr(hunter.publicKey()), sc.addr(exploit), sc.bytes(reveal), sc.addr(payTo)]),
    "claim_to (pays an M address)",
  ),
);
const after = {
  status: await read(tripwire, "status"),
  versions: await read(tripwire, "versions"),
  states: await Promise.all([decoy, ...production].map((p) => read(p, "state"))),
};
console.log(`  ${explorer("tx", claim.proof.hash)}`);
console.log(`  status=${JSON.stringify(after.status, (_, v) => (typeof v === "bigint" ? v.toString() : v))} versions=${JSON.stringify(after.versions)}`);

console.log("5. LPs keep their exit; trading is refused");
const shares = (await read(production[0], "shares", [sc.addr(admin.publicKey())])) as bigint;
keep(await submit(admin, invoke(production[0], "withdraw", [sc.addr(admin.publicKey()), sc.i128(shares / 10n)]), "LP withdraw (frozen pool)"));
refusals.push({
  label: "swap on a frozen pool refused",
  expected: "#1000 EnforcedPause",
  ...(await expectFailure(admin.publicKey(), invoke(production[1] ?? production[0], "swap", [sc.addr(admin.publicKey()), sc.bool(true), sc.i128(1_0000000n), sc.i128(0n)]))),
});

console.log("6. patch: timelocked and gated on the Stellar Registry");
const v2 = wasmHash("pool_v2");
const version = await nextVersion(proofs.contracts.registry, proofs.registryName);
keep(await submit(admin, invoke(tripwire, "propose_patch", [sc.bytes(v2), sc.str(version)]), `propose_patch v2 ${version}`));
refusals.push({
  label: "patch before the timelock refused",
  expected: "#8 TooEarly",
  ...(await expectFailure(admin.publicKey(), invoke(tripwire, "apply_patch", []))),
});
console.log(`  pending: ${JSON.stringify(await read(tripwire, "pending"), (_, v) => (typeof v === "bigint" ? v.toString() : v))}`);
console.log(`  after the delay, apply_patch needs the Registry to publish decoy-pool ${version} = v2 (bun run patch)`);

const bigints = (_: string, v: unknown) =>
  typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v;
writeProofs(
  JSON.parse(
    JSON.stringify(
      {
        ...proofs,
        demo: {
          ranAt: new Date().toISOString(),
          hunter: hunter.publicKey(),
          exploit,
          greedy,
          claimTx: claim.proof.hash,
          payTo,
          before,
          after,
          refusals,
        },
        transactions: [...proofs.transactions, ...txs],
      },
      bigints,
    ),
  ),
);
console.log(`\nwrote proofs/testnet.json (${txs.length} txs, ${refusals.length} refusals)`);

