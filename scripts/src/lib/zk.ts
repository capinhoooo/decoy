/**
 * Anonymous claims through the ZK claimer (zk/anon_claim_contract): notes, witness,
 * proving with nargo and bb, and the claimer calls. Hashing is done by the Rust
 * `zkwit` tool so it matches the contract byte for byte.
 */
import { Account, BASE_FEE, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { PASSPHRASE, ROOT, invoke, read, retry, sc, server, submit, type TxProof } from "./chain";

export const CIRCUIT_DIR = resolve(ROOT, "zk/anon_claim");
export const CLAIMER_DIR = resolve(ROOT, "zk/anon_claim_contract");
export const CLAIMER_WASM = resolve(CLAIMER_DIR, "target/wasm32v1-none/release/anon_claim_contract.wasm");
export const VK_PATH = resolve(CLAIMER_DIR, "fixtures/vk");
export const NOTE_PATH = process.env.ZK_NOTE_PATH ?? resolve(ROOT, ".decoy-zk-note.json");

/** What only the hunter knows. Losing it loses the claim; leaking it links the leaf. */
export interface Note {
  nullifier: string;
  secret: string;
  wasmHash: string;
  leaf: string;
}

/** BB and NARGO env vars, then PATH, then the official installers' default locations. */
function tool(name: "bb" | "nargo"): string {
  const env = process.env[name.toUpperCase()];
  if (env) return env;
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  const home = process.env.HOME ?? "";
  const fallback = name === "bb" ? `${home}/.bb/bb` : `${home}/.nargo/bin/nargo`;
  if (!existsSync(fallback)) throw new Error(`${name} not found: install with ${name === "bb" ? "bbup -v 6.1.0" : "noirup -v 1.0.0"}`);
  return fallback;
}

/** The pair the verifier is tested with; a different bb can change the proof format. */
export function checkToolchain() {
  const nargo = run([tool("nargo"), "--version"], ROOT);
  const bb = run([tool("bb"), "--version"], ROOT).trim();
  if (!nargo.includes("nargo version = 1.0.0\n") || bb !== "6.1.0") {
    throw new Error(`need nargo 1.0.0 and bb 6.1.0, found ${nargo.split("\n")[0]} and bb ${bb}`);
  }
}

function run(cmd: string[], cwd: string): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")} failed: ${r.stderr.toString().slice(-800)}`);
  return r.stdout.toString();
}

function zkwit(args: string[]): string {
  return run(
    ["cargo", "run", "--quiet", "--manifest-path", resolve(CLAIMER_DIR, "Cargo.toml"), "--example", "zkwit", "--", ...args],
    CLAIMER_DIR,
  ).trim();
}

/** 31 random bytes behind a zero byte: always below the BN254 modulus. */
export function randomField(): string {
  return Buffer.concat([Buffer.alloc(1), randomBytes(31)]).toString("hex");
}

export function newNote(wasmHash: string): Note {
  const nullifier = randomField();
  const secret = randomField();
  return { nullifier, secret, wasmHash, leaf: zkwit(["leaf", nullifier, secret, wasmHash]) };
}

export function saveNote(note: Note, path = NOTE_PATH) {
  if (existsSync(path)) throw new Error(`${path} exists: refusing to overwrite a note`);
  writeFileSync(path, JSON.stringify(note, null, 2) + "\n", { mode: 0o600 });
}

export function loadNote(path = NOTE_PATH): Note {
  return JSON.parse(readFileSync(path, "utf8"));
}

export interface Leaf {
  index: number;
  leaf: string;
  root: string;
  ledger: number;
}

const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString("hex");

/**
 * Every `committed` event of the claimer since `fromLedger`. Testnet RPC scans at most
 * 10,000 ledgers per call and keeps about 7 days, so this pages until the cursor
 * reaches the latest ledger; an empty page is not the end.
 */
export async function fetchLeaves(claimer: string, fromLedger: number): Promise<Leaf[]> {
  const topic = xdr.ScVal.scvSymbol("committed").toXDR("base64");
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [claimer], topics: [[topic]] }];
  const out: Leaf[] = [];
  let page = await retry(() => server.getEvents({ startLedger: fromLedger, filters, limit: 200 }));
  for (;;) {
    for (const e of page.events) {
      const v = scValToNative(e.value) as { index: number; leaf: Uint8Array; root: Uint8Array };
      out.push({ index: Number(v.index), leaf: hex(v.leaf), root: hex(v.root), ledger: e.ledger });
    }
    // Cursors are "<toid>-<event index>"; the ledger is the TOID's top 32 bits.
    if (Number(BigInt(page.cursor.split("-")[0]!) >> 32n) >= page.latestLedger) break;
    const cursor = page.cursor;
    page = await retry(() => server.getEvents({ cursor, filters, limit: 200 }));
  }
  out.sort((a, b) => a.index - b.index);
  out.forEach((l, i) => {
    if (l.index !== i) throw new Error(`missing leaf ${i}: start the scan from the claimer's deploy ledger`);
  });
  return out;
}

export interface ClaimInputs {
  proof: Buffer;
  publicInputs: Buffer;
  root: string;
  nullifierHash: string;
  index: number;
  anonymitySet: number;
}

/**
 * Proves the note against the newest root recorded before the Wasm hash was announced,
 * the only roots `claim_anon` accepts. Writes zk/anon_claim/Claim.toml (gitignored).
 */
export async function prove(opts: {
  claimer: string;
  tripwire: string;
  recipient: string;
  note: Note;
  fromLedger: number;
}): Promise<ClaimInputs> {
  const { claimer, tripwire, recipient, note } = opts;
  const announced = (await read(claimer, "announced_at", [sc.bytes(note.wasmHash)])) as number | undefined;
  if (announced == null) throw new Error("the Wasm hash is not announced (or the announcement expired)");
  const leaves = await fetchLeaves(claimer, opts.fromLedger);
  const index = leaves.findIndex((l) => l.leaf === note.leaf);
  if (index < 0) throw new Error("the note's leaf is not in the claimer's tree");
  const usable = leaves.filter((l) => l.ledger < announced);
  if (usable.length <= index) throw new Error("the note was committed in or after the announcement ledger");
  const tip = usable[usable.length - 1]!;
  const recorded = (await read(claimer, "root_ledger", [sc.bytes(tip.root)])) as number | undefined;
  if (recorded == null || recorded >= announced) throw new Error(`root ${tip.root.slice(0, 12)} is not usable (recorded ${recorded})`);

  const toml = resolve(CIRCUIT_DIR, "Claim.toml");
  const out = zkwit([
    "prover", toml, String(index), note.nullifier, note.secret, recipient, tripwire, note.wasmHash,
    ...usable.map((l) => l.leaf),
  ]);
  const root = /root ([0-9a-f]{64})/.exec(out)?.[1];
  if (root !== tip.root) throw new Error(`witness root ${root} differs from the on-chain root ${tip.root}`);

  checkToolchain();
  run([tool("nargo"), "execute", "claim", "-p", "Claim"], CIRCUIT_DIR);
  const dir = resolve(CIRCUIT_DIR, "target/claim");
  run([tool("bb"), "prove", "-t", "evm", "-b", "target/anon_claim.json", "-w", "target/claim.gz", "-k", VK_PATH, "-o", dir], CIRCUIT_DIR);
  run([tool("bb"), "verify", "-t", "evm", "-k", VK_PATH, "-p", `${dir}/proof`, "-i", `${dir}/public_inputs`], CIRCUIT_DIR);
  const publicInputs = readFileSync(`${dir}/public_inputs`);
  return {
    proof: readFileSync(`${dir}/proof`),
    publicInputs,
    root,
    nullifierHash: publicInputs.subarray(32, 64).toString("hex"),
    index,
    anonymitySet: usable.length,
  };
}

export const claimOp = (claimer: string, c: ClaimInputs, recipient: string, wasmHash: string) =>
  invoke(claimer, "claim_anon", [
    xdr.ScVal.scvBytes(c.proof),
    xdr.ScVal.scvBytes(c.publicInputs),
    sc.addr(recipient),
    sc.bytes(wasmHash),
  ]);

/** Simulation figures for an operation, so every deploy and claim reports its cost first. */
export interface Measured {
  label: string;
  minResourceFeeStroops: string;
  instructions: number;
  diskReadBytes: number;
  writeBytes: number;
  readOnlyEntries: number;
  readWriteEntries: number;
}

export async function measure(source: string, op: xdr.Operation, label: string): Promise<Measured> {
  const acct = await retry(() => server.getAccount(source));
  const tx = new TransactionBuilder(new Account(source, acct.sequenceNumber()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label}: simulation failed: ${sim.error}`);
  const data = sim.transactionData.build();
  const res = data.resources;
  const m: Measured = {
    label,
    minResourceFeeStroops: sim.minResourceFee,
    instructions: res.instructions,
    diskReadBytes: res.diskReadBytes,
    writeBytes: res.writeBytes,
    readOnlyEntries: res.footprint.readOnly.length,
    readWriteEntries: res.footprint.readWrite.length,
  };
  console.log(
    `  measured ${label}: resource fee ${(Number(m.minResourceFeeStroops) / 1e7).toFixed(4)} XLM, ` +
      `${m.instructions.toLocaleString()} instructions, ${m.readOnlyEntries}+${m.readWriteEntries} entries, ${m.writeBytes} B written`,
  );
  return m;
}

/** Fee actually charged, from the stored result XDR. */
export function feeCharged(p: TxProof): string {
  return xdr.TransactionResult.fromXDR(p.resultXdr, "base64").feeCharged.toString();
}

/** Bytes of the signed envelope, against the 132,096 B transaction size limit. */
export function envelopeSize(p: TxProof): number {
  return Buffer.from(p.envelopeXdr, "base64").length;
}

export async function measureAndSubmit(
  source: Keypair,
  op: xdr.Operation,
  label: string,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal; measured: Measured }> {
  const m = await measure(source.publicKey(), op, label);
  const r = await submit(source, op, label);
  return { ...r, measured: m };
}
