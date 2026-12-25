/**
 * Second half of the lifecycle, after `bun run demo` froze the fleet:
 *   1. publish the patched build (pool-v2) in the Stellar Registry at the proposed version
 *   2. wait out the timelock, then apply_patch (permissionless; the Registry gate is on-chain)
 *   3. rotate in a fresh decoy (a claimed decoy is drained for good), refund the bounty, re-arm
 * Appends every tx to proofs/testnet.json under `lifecycle`.
 */
import { scValToNative } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import {
  ensureUploaded,
  firstDepositShares,
  explorer,
  invoke,
  loadKeys,
  nextVersion,
  read,
  readProofs,
  sc,
  submit,
  wasmHash,
  writeProofs,
  type TxProof,
} from "./lib/chain";
import { ownerCall } from "./lib/owner";

const proofs = readProofs();
if (!proofs?.demo) throw new Error("run `bun run demo` first: patch follows a frozen fleet");
const { tripwire, tokens, registry } = proofs.contracts;
const name: string = proofs.registryName;
const UNIT = 10_000_000n;

const txs: TxProof[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);
const { admin } = await loadKeys(["admin"]);
const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString("hex");

let pending = (await read(tripwire, "pending")) as { hash: Uint8Array; version: string; eta: bigint } | undefined;
if (!pending) throw new Error("no pending patch: the demo proposes one");
const v2 = wasmHash("pool_v2");
if (hex(pending.hash) !== v2) throw new Error(`pending hash ${hex(pending.hash)} is not the local pool_v2 build ${v2}`);

// Versions only move forward in the Registry. If this version is taken (an earlier run
// published it), re-propose under the next free one; that restarts the timelock.
const free = await nextVersion(registry, name, pending.version);
const taken = await read(registry, "fetch_hash", [sc.str(name), sc.str(pending.version)]).catch(() => null);
if (taken && hex(taken) !== v2 && free !== pending.version) {
  keep(await submit(admin, await ownerCall(admin, tripwire, "propose_patch", [sc.bytes(v2), sc.str(free)]), `propose_patch v2 ${free}`));
  pending = (await read(tripwire, "pending")) as typeof pending;
}
if (!pending) throw new Error("pending patch disappeared");
console.log(`1. publish ${name}@${pending.version} = pool-v2 in the Stellar Registry`);
await ensureUploaded(admin, "pool_v2");
const published = await read(registry, "fetch_hash", [sc.str(name), sc.str(pending.version)]).catch(() => null);
if (published && hex(published) === v2) {
  console.log("  already published");
} else {
  keep(
    await submit(
      admin,
      invoke(registry, "publish_hash", [sc.str(name), sc.addr(admin.publicKey()), sc.bytes(v2), sc.str(pending.version)]),
      `registry publish_hash ${name}@${pending.version}`,
    ),
  );
}

console.log(`2. wait for the timelock (eta ${new Date(Number(pending.eta) * 1000).toISOString()}), then apply_patch`);
while (Date.now() / 1000 < Number(pending.eta) + 6) await Bun.sleep(2_000);
// Permissionless: any funded account can apply a due, published patch.
keep(await submit(admin, invoke(tripwire, "apply_patch", []), "apply_patch"));
console.log(`  versions after patch: ${JSON.stringify(await read(tripwire, "versions"))}`);

console.log("3. rotate in a fresh decoy, refund the bounty, seed and checkpoint it");
const rotated = keep(
  await submit(
    admin,
    await ownerCall(admin, tripwire, "rotate_decoy", [sc.vec([sc.addr(tokens.DCA), sc.addr(tokens.DCB)]), sc.bytes(randomBytes(32).toString("hex"))]),
    "rotate_decoy",
  ),
);
const decoy = scValToNative(rotated.returnValue!) as string;
const bounty = BigInt(proofs.bounty);
keep(
  await submit(
    admin,
    invoke(tokens.XLM, "transfer", [sc.addr(admin.publicKey()), sc.addr(tripwire), sc.i128(bounty)]),
    "refund bounty",
  ),
);
keep(
  await submit(
    admin,
    invoke(decoy, "deposit", [
      sc.addr(admin.publicKey()),
      sc.i128(1_000n * UNIT),
      sc.i128(2_000n * UNIT),
      sc.i128(firstDepositShares(1_000n * UNIT, 2_000n * UNIT)),
    ]),
    "seed new decoy",
  ),
);
keep(await submit(admin, invoke(tripwire, "poke", [sc.addr(decoy)]), "poke new decoy"));

const status = await read(tripwire, "status");
const versions = await read(tripwire, "versions");
console.log(`  status=${JSON.stringify(status)} versions=${JSON.stringify(versions)} decoy=${decoy}`);
writeProofs(
  JSON.parse(
    JSON.stringify(
      {
        ...proofs,
        contracts: { ...proofs.contracts, decoy, previousDecoys: [...(proofs.contracts.previousDecoys ?? []), proofs.contracts.decoy] },
        wasm: { ...proofs.wasm, pool_v2: v2 },
        lifecycle: {
          ranAt: new Date().toISOString(),
          publishedVersion: pending.version,
          patchedHash: v2,
          newDecoy: decoy,
          status,
          versions,
        },
        transactions: [...proofs.transactions, ...txs],
      },
      (_, v) => (typeof v === "bigint" ? v.toString() : v),
    ),
  ),
);
console.log(`tripwire ${explorer("contract", tripwire)}\nwrote proofs/testnet.json (${txs.length} txs)`);
