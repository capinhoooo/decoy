import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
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
// KEYS_PATH lets a separate fleet (the ZK one) keep its own keys away from the main deploy keys.
export const KEYS = process.env.KEYS_PATH ? resolve(process.env.KEYS_PATH) : resolve(ROOT, ".decoy-keys.json");

export const RPC_URL = process.env.RPC_URL ?? "https://soroban-testnet.stellar.org";
export const PASSPHRASE = process.env.NETWORK_PASSPHRASE ?? Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);
// The 100-stroop minimum gets dropped whenever testnet Soroban inclusion fees rise above it.
export const INCLUSION_FEE = process.env.INCLUSION_FEE ?? "10000";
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

/** Runs on the simulated auth entries before anything is signed; throw to refuse. */
export type AuthGuard = (auth: xdr.SorobanAuthorizationEntry[]) => void;

/** Simulates, assembles, signs, sends and waits. Throws with decoded diagnostics on failure. */
export async function submit(
  source: Keypair,
  op: xdr.Operation,
  label: string,
  authGuard?: AuthGuard,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await submitRetryingDrops(source, op, label, authGuard);
    } catch (err) {
      // A load-balanced RPC can simulate on a node behind the ledger that applies the tx;
      // the failed tx changed no state, so re-simulate a ledger later (up to 3 attempts).
      if (err instanceof ResourceLimitError && attempt < 3) {
        console.log(`  ${label}: ${err.hash} failed on a stale simulation, retrying`);
        await Bun.sleep(6_000);
        continue;
      }
      throw err;
    }
  }
}

async function submitRetryingDrops(
  source: Keypair,
  op: xdr.Operation,
  label: string,
  authGuard?: AuthGuard,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal }> {
  try {
    return await submitOnce(source, op, label, authGuard);
  } catch (err) {
    // A tx dropped from the queue past its time bound can never land, so sending again is safe.
    if (err instanceof DroppedError) {
      console.log(`  ${label}: ${err.hash} was dropped and has expired, sending again`);
      return submitOnce(source, op, label, authGuard);
    }
    throw err;
  }
}

/** Both failures mean the simulation saw older state than the ledger that applied the tx. */
export function isStaleSimulation(result: string, diagnostics: string): boolean {
  return result.includes("resource_limit_exceeded") || diagnostics.includes("outside of the footprint");
}

class ResourceLimitError extends Error {
  constructor(readonly hash: string, message: string) {
    super(message);
  }
}

class DroppedError extends Error {
  constructor(readonly hash: string, message: string) {
    super(message);
  }
}

async function submitOnce(
  source: Keypair,
  op: xdr.Operation,
  label: string,
  authGuard?: AuthGuard,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal }> {
  const account = await retry(() => server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(account, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(raw));
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label}: simulation failed: ${sim.error}`);
  }
  authGuard?.(sim.result?.auth ?? []);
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
    const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
    // 30 s past the bound covers ledger close time lagging the local clock.
    const expired = maxTime > 0 && Date.now() / 1000 > maxTime + 30;
    const late = expired ? await retry(() => server.getTransaction(sent.hash)) : null;
    if (late?.status === rpc.Api.GetTransactionStatus.NOT_FOUND) throw new DroppedError(sent.hash, `${label}: ${sent.hash} dropped`);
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
    const diagText = JSON.stringify(diag, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    if (proof.status === "FAILED" && isStaleSimulation(JSON.stringify(res.resultXdr), diagText)) {
      throw new ResourceLimitError(sent.hash, `${label}: ${sent.hash} failed on a stale simulation`);
    }
    throw new Error(`${label}: ${sent.hash} failed: ${JSON.stringify(diag.slice(-3), (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  }
  console.log(`  ${label}: ${sent.hash}`);
  return {
    proof,
    returnValue: res.status === rpc.Api.GetTransactionStatus.SUCCESS ? res.returnValue : undefined,
  };
}

/** Extends ledger entries we do not own (permissionless) to `extendTo` ledgers; the source pays the rent. */
export async function extendTtl(source: Keypair, keys: xdr.LedgerKey[], extendTo: number, label: string) {
  const account = await retry(() => server.getAccount(source.publicKey()));
  const raw = new TransactionBuilder(account, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.extendFootprintTtl({ extendTo }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(raw));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label}: simulation failed: ${sim.error}`);
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(source);
  const sent = await retry(() => server.sendTransaction(tx));
  if (sent.status === "ERROR") throw new Error(`${label}: send failed: ${sent.errorResult?.toXDR("base64")}`);
  const res = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: rpc.LinearSleepStrategy });
  if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${label}: ${sent.hash} ${res.status}`);
  console.log(`  ${label}: ${sent.hash}`);
}

export function invoke(contractId: string, method: string, args: xdr.ScVal[]): xdr.Operation {
  return new Contract(contractId).call(method, ...args);
}

/** Read-only call: simulated from a null source account, nothing is signed or sent. */
export async function read(contractId: string, method: string, args: xdr.ScVal[] = []) {
  const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
    fee: INCLUSION_FEE,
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
  const tx = new TransactionBuilder(account, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("classic tx failed");
  await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: rpc.LinearSleepStrategy });
}

/** First-deposit shares for (a, b): isqrt(a*b) minus the 1,000 the pool locks forever. */
export function firstDepositShares(a: bigint, b: bigint): bigint {
  let x = a * b;
  let y = (x + 1n) / 2n;
  while (y < x) [x, y] = [y, (y + (a * b) / y) / 2n];
  return x - 1_000n;
}

/** Next free patch version for `name`: the Registry only accepts strictly greater versions. */
export async function nextVersion(registry: string, name: string, floor = "0.2.0"): Promise<string> {
  const current = (await read(registry, "current_version", [sc.str(name)]).catch(() => null)) as string | null;
  if (!current) return floor;
  const [maj, min, pat] = current.split(".").map(Number);
  return `${maj}.${min}.${pat + 1}`;
}

export function readProofs(): any {
  return existsSync(PROOFS) ? JSON.parse(readFileSync(PROOFS, "utf8")) : null;
}

export function writeProofs(data: unknown) {
  mkdirSync(dirname(PROOFS), { recursive: true });
  writeFileSync(PROOFS, JSON.stringify(data, null, 2) + "\n");
}

export const explorer = (kind: "tx" | "contract", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

/** Contract address a deployer will get for `salt`, as the host derives it (CAP-46). */
export function contractIdFor(deployer: string, salt: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(PASSPHRASE)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(deployer).toScAddress(),
          salt,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

/** Simulation-only call that is expected to fail; returns the contract error code. */
export async function expectFailure(
  source: string,
  op: xdr.Operation,
): Promise<{ error: string; code?: number }> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationError(sim)) throw new Error("expected the simulation to fail");
  const m = /Error\(Contract, #(\d+)\)/.exec(sim.error);
  return { error: sim.error.split("\n")[0], code: m ? Number(m[1]) : undefined };
}
