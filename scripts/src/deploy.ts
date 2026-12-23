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

