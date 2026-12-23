import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  StrKey,
  xdr,
} from "@stellar/stellar-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../../..");
export const WASM_DIR = resolve(ROOT, "contracts/target/wasm32v1-none/release");
export const PROOFS = process.env.PROOFS_PATH ?? resolve(ROOT, "proofs/testnet.json");
const KEYS = resolve(ROOT, ".decoy-keys.json");

export const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = process.env.NETWORK_PASSPHRASE ?? Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);
export const HORIZON_URL = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const NULL_ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));

if (PASSPHRASE !== Networks.TESTNET) {
  throw new Error("scripts only run against testnet: they fund keys with friendbot");
}

/** A recorded transaction. XDR is kept because public RPC forgets it after 7 days. */
export interface TxProof {
  label: string;
  hash: string;
  ledger: number;
  createdAt: number;
  status: "SUCCESS" | "FAILED";
  envelopeXdr: string;
  resultXdr: string;
  resultMetaXdr: string;
}

/** Testnet keys live in a gitignored file at the repo root and are created on first run. */
export async function loadKeys(names: string[]): Promise<Record<string, Keypair>> {
  const stored: Record<string, string> = existsSync(KEYS)
    ? JSON.parse(readFileSync(KEYS, "utf8"))
    : {};
  const out: Record<string, Keypair> = {};
  for (const name of names) {
    if (!stored[name]) {
      const kp = Keypair.random();
      await server.fundAddress(kp.publicKey());
      stored[name] = kp.secret();
      console.log(`funded new testnet key ${name}: ${kp.publicKey()}`);
    }
    out[name] = Keypair.fromSecret(stored[name]);
  }
  writeFileSync(KEYS, JSON.stringify(stored, null, 2), { mode: 0o600 });
  return out;
}

