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

export function wasm(name: string): Buffer {
  return readFileSync(resolve(WASM_DIR, `${name}.wasm`));
}

export function wasmHash(name: string): string {
  return Buffer.from(hash(wasm(name))).toString("hex");
}

/** Retries transient RPC overload ("preflight queue full", 429, 5xx) with backoff. */
export async function retry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const transient = e?.code === -32004 || /queue full|429|50[234]|ECONNRESET|timeout/i.test(msg);
      if (!transient || i >= attempts - 1) throw e;
      await Bun.sleep(1_000 * 2 ** i);
    }
  }
}

/** Simulates, assembles, signs, sends and waits. Throws with decoded diagnostics on failure. */
export async function submit(
  source: Keypair,
  op: xdr.Operation,
  label: string,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal }> {
  const account = await retry(() => server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(raw));
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label}: simulation failed: ${sim.error}`);
  }
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(source);
  const sent = await retry(() => server.sendTransaction(tx));
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed: ${sent.errorResult?.toXDR("base64")}`);
  }
  const res = await server.pollTransaction(sent.hash, {
    attempts: 30,
    sleepStrategy: rpc.LinearSleepStrategy,
  });
  if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new Error(`${label}: ${sent.hash} not found after polling`);
  }
  const proof: TxProof = {
    label,
    hash: sent.hash,
    ledger: res.ledger,
    createdAt: res.createdAt,
    status: res.status === rpc.Api.GetTransactionStatus.SUCCESS ? "SUCCESS" : "FAILED",
    envelopeXdr: res.envelopeXdr.toXDR("base64"),
    resultXdr: res.resultXdr.toXDR("base64"),
    resultMetaXdr: res.resultMetaXdr.toXDR("base64"),
  };
  if (proof.status !== "SUCCESS") {
    const diag = rpc.inspectDiagnosticEvents(res);
    throw new Error(`${label}: ${sent.hash} failed: ${JSON.stringify(diag.slice(-3))}`);
  }
  console.log(`  ${label}: ${sent.hash}`);
  return {
    proof,
    returnValue: res.status === rpc.Api.GetTransactionStatus.SUCCESS ? res.returnValue : undefined,
  };
}

export function invoke(contractId: string, method: string, args: xdr.ScVal[]): xdr.Operation {
  return new Contract(contractId).call(method, ...args);
}

/** Read-only call: simulated from a null source account, nothing is signed or sent. */
export async function read(contractId: string, method: string, args: xdr.ScVal[] = []) {
  const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
    fee: BASE_FEE,
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(invoke(contractId, method, args))
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method}: ${sim.error}`);
  return sim.result ? scValToNative(sim.result.retval) : undefined;
}

export const sc = {
  addr: (a: string) => new Address(a).toScVal(),
  str: (s: string) => nativeToScVal(s, { type: "string" }),
  i128: (n: bigint) => nativeToScVal(n, { type: "i128" }),
  u32: (n: number) => nativeToScVal(n, { type: "u32" }),
  u64: (n: bigint) => nativeToScVal(n, { type: "u64" }),
  bytes: (hex: string) => nativeToScVal(Buffer.from(hex, "hex")),
  bool: (b: boolean) => nativeToScVal(b),
  vec: (items: xdr.ScVal[]) => xdr.ScVal.scvVec(items),
};

/** SAC for a classic asset issued by `issuer`, created on first use. */
export async function ensureSac(issuer: Keypair, code: string): Promise<string> {
  const asset = new Asset(code, issuer.publicKey());
  const id = asset.contractId(PASSPHRASE);
  const exists = await server
    .getContractData(id, xdr.ScVal.scvLedgerKeyContractInstance())
    .then(() => true)
    .catch(() => false);
  if (!exists) await submit(issuer, Operation.createStellarAssetContract({ asset }), `sac ${code}`);
  return id;
}

/**
 * Uploads a wasm unless the code entry already exists on chain. Uses the official
 * CLI: while testnet's Soroban state sits above its 7 GB target, rent makes a first
 * upload cost more than a tx fee field can hold (uint32), and the CLI wraps such
 * txs in a fee bump. Re-runs and judges reuse the code entries we keep alive.
 */
export async function ensureUploaded(source: Keypair, name: string): Promise<string> {
  const h = wasmHash(name);
  const key = xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(h, "hex") }),
  );
  const found = await server.getLedgerEntries(key);
  if (found.entries.length > 0) return h;
  await topUp(source, 9_000);
  const proc = Bun.spawn(
    ["stellar", "contract", "upload", "--wasm", resolve(WASM_DIR, `${name}.wasm`), "--network", "testnet"],
    // The secret goes through the environment, not argv, so it never shows in `ps`.
    { env: { ...process.env, STELLAR_ACCOUNT: source.secret() }, stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0 || !out.includes(h)) throw new Error(`upload ${name} failed: ${err.slice(-500)}`);
  console.log(`  upload ${name}: ${h}`);
  return h;
}

/** Native XLM balance of a G account, in whole XLM. */
export async function xlmBalance(account: string): Promise<number> {
  const { Horizon } = await import("@stellar/stellar-sdk");
  const a = await new Horizon.Server(HORIZON_URL).loadAccount(account);
  return Number(a.balances.find((b) => b.asset_type === "native")?.balance ?? 0);
}

/** Tops `target` up with friendbot funds: each fresh account is merged into it (about 10,000 XLM). */
export async function topUp(target: Keypair, minXlm: number) {
  for (let i = 0; i < 4 && (await xlmBalance(target.publicKey())) < minXlm; i++) {
    const donor = Keypair.random();
    await server.fundAddress(donor.publicKey());
    await submitClassic(donor, Operation.accountMerge({ destination: target.publicKey() }));
  }
}

async function submitClassic(source: Keypair, op: xdr.Operation) {
  const account = await server.getAccount(source.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("classic tx failed");
  await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: rpc.LinearSleepStrategy });
}

