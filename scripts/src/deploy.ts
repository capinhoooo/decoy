/**
 * Deploys a Decoy fleet on testnet and seeds it. Idempotent for uploads and SACs;
 * each run deploys a fresh tripwire and fleet, and rewrites proofs/testnet.json.
 *
 * Order matters for the release flow: pool-v2 is NOT uploaded here. It is
 * published to the Stellar Registry first, at patch time, because anyone could
 * otherwise claim an uploaded hash under their own name first.
 */
import { Address, Asset, Operation, scValToNative } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PASSPHRASE,
  RPC_URL,
  ensureSac,
  ensureUploaded,
  firstDepositShares,
  explorer,
  invoke,
  loadKeys,
  read,
  sc,
  submit,
  writeProofs,
  ROOT,
  type TxProof,
} from "./lib/chain";

/** Stellar Registry, unverified subregistry on testnet (bare names on-chain). */
const REGISTRY = process.env.REGISTRY_ID ?? "CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S";
const REGISTRY_NAME = process.env.REGISTRY_NAME ?? "decoy-pool";
const TAG = "decoy-pool";
const FLEET = Number(process.env.FLEET_SIZE ?? 3);
const BOUNTY = 100_0000000n; // 100 XLM
const PATCH_DELAY_SECS = BigInt(process.env.PATCH_DELAY_SECS ?? 120);
const UNIT = 10_000_000n;
const DECOY = { a: 1_000n * UNIT, b: 2_000n * UNIT };
const PROD_MULT = 10n;

const txs: TxProof[] = [];
const keep = <T extends { proof: TxProof }>(r: T): T => (txs.push(r.proof), r);

const { admin } = await loadKeys(["admin"]);
console.log(`admin ${admin.publicKey()}`);

console.log("1. upload wasm");
const hashes = {
  pool_v1: await ensureUploaded(admin, "pool_v1"),
  pool_frozen: await ensureUploaded(admin, "pool_frozen"),
  tripwire: await ensureUploaded(admin, "tripwire"),
};

// Deploy only SEP-58 release builds: `bun run build:release` writes them and release.json.
const release = JSON.parse(readFileSync(join(ROOT, "proofs", "source", "release.json"), "utf8"));
for (const [name, hash] of Object.entries(hashes)) {
  if (release.wasm[name] !== hash) throw new Error(`${name} ${hash} is not the release build: run \`bun run build:release\``);
}

console.log("2. test assets (SACs issued by admin) and the XLM bounty token");
const dca = await ensureSac(admin, "DCA");
const dcb = await ensureSac(admin, "DCB");
const xlm = Asset.native().contractId(PASSPHRASE);

console.log("3. tripwire (owns the tag, holds the bounty)");
const deployed = keep(
  await submit(
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash: Buffer.from(hashes.tripwire, "hex"),
      salt: randomBytes(32),
      constructorArgs: [
        sc.addr(admin.publicKey()),
        sc.str(TAG),
        sc.bytes(hashes.pool_v1),
        sc.bytes(hashes.pool_frozen),
        sc.addr(xlm),
        sc.i128(BOUNTY),
        sc.u64(PATCH_DELAY_SECS),
        sc.addr(REGISTRY),
        sc.str(REGISTRY_NAME),
      ],
    }),
    "deploy tripwire",
  ),
);
const tripwire = scValToNative(deployed.returnValue!) as string;

console.log(`4. fleet of ${FLEET} on ExternalRef(tripwire, "${TAG}"), index 0 is the decoy`);
const fleetTx = keep(
  await submit(
    admin,
    // init_args for each pool's constructor: the reference AMM takes (token_a, token_b).
    invoke(tripwire, "deploy_fleet", [
      sc.u32(FLEET),
      sc.vec([sc.addr(dca), sc.addr(dcb)]),
      sc.bytes(randomBytes(32).toString("hex")),
    ]),
    "deploy_fleet",
  ),
);
const fleet = scValToNative(fleetTx.returnValue!) as string[];

console.log("5. fund bounty, seed liquidity, checkpoint every pool");
keep(
  await submit(
    admin,
    invoke(xlm, "transfer", [sc.addr(admin.publicKey()), sc.addr(tripwire), sc.i128(BOUNTY)]),
    "fund bounty",
  ),
);
for (const [i, pool] of fleet.entries()) {
  const m = i === 0 ? 1n : PROD_MULT;
  // admin issues DCA/DCB, so its transfers mint and no trustline is needed.
  keep(
    await submit(
      admin,
      invoke(pool, "deposit", [
        sc.addr(admin.publicKey()),
        sc.i128(DECOY.a * m),
        sc.i128(DECOY.b * m),
        // Slippage bound: a front-run first deposit would mint us fewer shares.
        sc.i128(firstDepositShares(DECOY.a * m, DECOY.b * m)),
      ]),
      `seed ${i === 0 ? "decoy" : `pool ${i}`}`,
    ),
  );
  keep(await submit(admin, invoke(tripwire, "poke", [sc.addr(pool)]), `poke ${i}`));
}

const status = await read(tripwire, "status");
const versions = await read(tripwire, "versions");
writeProofs({
  network: "testnet",
  rpcUrl: RPC_URL,
  generatedAt: new Date().toISOString(),
  contracts: {
    tripwire,
    decoy: fleet[0],
    production: fleet.slice(1),
    tokens: { DCA: dca, DCB: dcb, XLM: xlm },
    registry: REGISTRY,
  },
  tag: { owner: tripwire, name: TAG },
  registryName: REGISTRY_NAME,
  wasm: hashes,
  release: { image: release.image, archive: release.archive, sha256: release.sha256, uri: release.uri },
  bounty: BOUNTY.toString(),
  patchDelaySecs: Number(PATCH_DELAY_SECS),
  admin: admin.publicKey(),
  transactions: txs,
});
console.log(`\nstatus=${JSON.stringify(status)} versions=${JSON.stringify(versions)}`);
console.log(`tripwire ${explorer("contract", tripwire)}`);
console.log("wrote proofs/testnet.json");
