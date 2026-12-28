/**
 * Anonymous claims through the ZK claimer (zk/anon_claim_contract): notes, witness,
 * proving with nargo and bb, and the claimer calls. Hashing is done by the Rust
 * `zkwit` tool so it matches the contract byte for byte.
 */
import { Account, BASE_FEE, Keypair, TransactionBuilder, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertRelayerSafe } from "./auth-guard";
import { PASSPHRASE, ROOT, invoke, read, retry, sc, server, submit, type AuthGuard, type TxProof } from "./chain";

export const CIRCUIT_DIR = resolve(ROOT, "zk/anon_claim");
export const CLAIMER_DIR = resolve(ROOT, "zk/anon_claim_contract");
export const CLAIMER_WASM = resolve(CLAIMER_DIR, "target/wasm32v1-none/release/anon_claim_contract.wasm");
export const VK_PATH = resolve(CLAIMER_DIR, "fixtures/vk");
export const NOTE_PATH = process.env.ZK_NOTE_PATH ?? resolve(ROOT, ".decoy-zk-note.json");
export const ARTIFACT = resolve(CIRCUIT_DIR, "target/anon_claim.json");
/** Where the public proof and inputs of the last claim are kept; never the witness. */
export const PUBLIC_OUT = resolve(CIRCUIT_DIR, "target/claim");

/** What only the hunter knows. Losing it loses the claim; leaking it links the leaf. */
export interface Note {
  nullifier: string;
  secret: string;
  wasmHash: string;
  leaf: string;
}

type Tool = "bb" | "nargo" | "noir-execute";

/** BB, NARGO and NOIR_EXECUTE env vars, then PATH, then the official installers' default locations. */
function tool(name: Tool): string {
  const env = process.env[name.toUpperCase().replace("-", "_")];
  if (env) return env;
  const onPath = Bun.which(name);
  if (onPath) return onPath;
  const home = process.env.HOME ?? "";
  const fallback = name === "bb" ? `${home}/.bb/bb` : `${home}/.nargo/bin/${name}`;
  if (!existsSync(fallback)) throw new Error(`${name} not found: install with ${name === "bb" ? "bbup -v 6.1.0" : "noirup -v 1.0.0"}`);
  return fallback;
}

/** The pair the verifier is tested with; a different bb can change the proof format. */
export function checkToolchain() {
  const nargo = run([tool("nargo"), "--version"], ROOT);
  const exec = run([tool("noir-execute"), "--version"], ROOT).trim();
  const bb = run([tool("bb"), "--version"], ROOT).trim();
  if (!nargo.includes("nargo version = 1.0.0\n") || exec !== "noir-execute version = 1.0.0" || bb !== "6.1.0") {
    throw new Error(`need nargo 1.0.0 and bb 6.1.0, found ${nargo.split("\n")[0]}, ${exec} and bb ${bb}`);
  }
}

/** Secrets go in `stdin`, never in `cmd`: argv is visible to every local user in `ps`. */
function run(cmd: string[], cwd: string, stdin?: string): string {
  const r = Bun.spawnSync(cmd, { cwd, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")} failed: ${r.stderr.toString().slice(-800)}`);
  return r.stdout.toString();
}

let zkwitBin: string | undefined;

/** The Rust witness tool, built once per run in the optimized `witness` profile; field values travel one per line on stdin. */
function zkwit(args: string[], lines: string[]): string {
  if (!zkwitBin) {
    run(["cargo", "build", "--quiet", "--profile", "witness", "--manifest-path", resolve(CLAIMER_DIR, "Cargo.toml"), "--example", "zkwit"], CLAIMER_DIR);
    zkwitBin = resolve(CLAIMER_DIR, "target/witness/examples/zkwit");
  }
  return run([zkwitBin, ...args], CLAIMER_DIR, lines.join("\n") + "\n").trim();
}

/** 31 random bytes behind a zero byte: always below the BN254 modulus. */
export function randomField(): string {
  return Buffer.concat([Buffer.alloc(1), randomBytes(31)]).toString("hex");
}

export function newNote(wasmHash: string): Note {
  const nullifier = randomField();
  const secret = randomField();
  return { nullifier, secret, wasmHash, leaf: zkwit(["leaf"], [nullifier, secret, wasmHash]) };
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
  txHash: string;
}

const hex = (v: unknown) => Buffer.from(v as Uint8Array).toString("hex");
const HEX32 = /^[0-9a-f]{64}$/;

/**
 * Every `committed` event of the claimer since `fromLedger`. Testnet RPC scans at most
 * 10,000 ledgers per call and keeps about 7 days, so this pages until the cursor
 * reaches the latest ledger; an empty page is not the end.
 */
export async function fetchLeavesRpc(claimer: string, fromLedger: number): Promise<Leaf[]> {
  const topic = xdr.ScVal.scvSymbol("committed").toXDR("base64");
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [claimer], topics: [[topic]] }];
  const out: Leaf[] = [];
  let page = await retry(() => server.getEvents({ startLedger: fromLedger, filters, limit: 200 }));
  for (;;) {
    for (const e of page.events) {
      const v = scValToNative(e.value) as { index: number; leaf: Uint8Array; root: Uint8Array };
      out.push({ index: Number(v.index), leaf: hex(v.leaf), root: hex(v.root), ledger: e.ledger, txHash: e.txHash });
    }
    // Cursors are "<toid>-<event index>"; the ledger is the TOID's top 32 bits.
    if (Number(BigInt(page.cursor.split("-")[0]!) >> 32n) >= page.latestLedger) break;
    const cursor = page.cursor;
    page = await retry(() => server.getEvents({ cursor, filters, limit: 200 }));
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Leaves as the Decoy API indexed them (`GET /v1/zk/leaves`), page by page. Untrusted until checkLeaves. */
export async function fetchLeavesApi(api: string, claimer: string, fetcher: typeof fetch = fetch): Promise<Leaf[]> {
  const out: Leaf[] = [];
  const limit = 1000;
  for (;;) {
    const url = new URL("/v1/zk/leaves", api);
    url.searchParams.set("from", String(out.length));
    url.searchParams.set("limit", String(limit));
    const res = await fetcher(url, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`${url.origin}/v1/zk/leaves: HTTP ${res.status}`);
    const body = (await res.json()) as { claimer?: unknown; leaves?: unknown; nextIndex?: unknown };
    if (body.claimer !== claimer) throw new Error(`the API serves claimer ${String(body.claimer)}, not ${claimer}`);
    if (!Array.isArray(body.leaves)) throw new Error("the API returned no leaves array");
    for (const l of body.leaves as Record<string, unknown>[]) {
      const ok =
        Number.isInteger(l.index) && typeof l.leaf === "string" && HEX32.test(l.leaf) && typeof l.root === "string" &&
        HEX32.test(l.root) && Number.isInteger(l.ledger) && typeof l.txHash === "string";
      if (!ok) throw new Error(`the API returned a malformed leaf: ${JSON.stringify(l).slice(0, 200)}`);
      out.push({ index: l.index as number, leaf: l.leaf as string, root: l.root as string, ledger: l.ledger as number, txHash: l.txHash as string });
    }
    if (body.nextIndex !== out.length) throw new Error(`the API's nextIndex ${String(body.nextIndex)} does not follow its leaves`);
    if (body.leaves.length < limit) return out;
  }
}

/** Root after each append, computed by zkwit with the contract's own Poseidon2. */
export function treeRoots(leaves: string[]): string[] {
  if (!leaves.length) return [];
  return zkwit(["roots"], leaves).split("\n").map((l) => l.trim());
}

export interface ChainTree {
  nextIndex: number;
  latestRoot: string | null;
}

export async function chainTree(claimer: string): Promise<ChainTree> {
  const [next, latest] = await Promise.all([read(claimer, "next_index"), read(claimer, "latest_root")]);
  return { nextIndex: Number(next), latestRoot: latest == null ? null : hex(latest) };
}

/**
 * Accepts a leaf list only if it is exactly the claimer's tree: indices 0..n-1, every
 * stored root equal to the recomputed one, n equal to `next_index` and the last root
 * equal to `latest_root`. Poseidon2 binds the root to every leaf, so no source can
 * drop, reorder or swap a leaf and still match the chain.
 */
export function checkLeaves(leaves: Leaf[], chain: ChainTree, source: string) {
  leaves.forEach((l, i) => {
    if (l.index !== i) throw new Error(`${source}: leaf ${i} is missing (got index ${l.index})`);
  });
  if (leaves.length !== chain.nextIndex) {
    throw new Error(`${source}: ${leaves.length} leaves, the claimer holds ${chain.nextIndex}`);
  }
  const roots = treeRoots(leaves.map((l) => l.leaf));
  roots.forEach((r, i) => {
    if (r !== leaves[i]!.root) throw new Error(`${source}: leaf ${i} root ${leaves[i]!.root.slice(0, 12)} is not the recomputed ${r.slice(0, 12)}`);
  });
  if ((roots.at(-1) ?? null) !== chain.latestRoot) {
    throw new Error(`${source}: recomputed root ${roots.at(-1)} is not the claimer's latest_root ${chain.latestRoot}`);
  }
}

/**
 * The claimer's leaves, checked against its on-chain root. RPC first while it still keeps
 * events from `fromLedger`; DECOY_API (the backend's /v1/zk/leaves) is preferred when set
 * and is the fallback once RPC retention has passed. A source that fails the check is
 * skipped, never trusted.
 */
export async function fetchLeaves(
  claimer: string,
  fromLedger: number,
  { api = process.env.DECOY_API, tree = chainTree }: { api?: string; tree?: (claimer: string) => Promise<ChainTree> } = {},
): Promise<Leaf[]> {
  const oldest = (await retry(() => server.getHealth())).oldestLedger;
  const sources: [string, () => Promise<Leaf[]>][] = [];
  const rpcSource: [string, () => Promise<Leaf[]>] = [
    "rpc",
    async () => {
      if (fromLedger < oldest) throw new Error(`RPC keeps events from ledger ${oldest}, the claimer was deployed at ${fromLedger}; set DECOY_API`);
      return fetchLeavesRpc(claimer, fromLedger);
    },
  ];
  if (api) sources.push([`api ${new URL(api).origin}`, () => fetchLeavesApi(api, claimer)]);
  sources.push(rpcSource);
  const errors: string[] = [];
  for (const [name, load] of sources) {
    // Twice: a commit landing between the two reads makes the counts differ once.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const leaves = await load();
        checkLeaves(leaves, await tree(claimer), name);
        if (name !== "rpc") console.log(`  ${leaves.length} leaves from ${name}, checked against the on-chain root`);
        return leaves;
      } catch (e) {
        if (attempt === 1) errors.push(String((e as Error).message ?? e));
      }
    }
  }
  throw new Error(`no source gave the claimer's leaves:\n  ${errors.join("\n  ")}`);
}

export interface ClaimInputs {
  proof: Buffer;
  publicInputs: Buffer;
  root: string;
  nullifierHash: string;
  index: number;
  anonymitySet: number;
}

/** Witness files from before proving moved to a private temp dir; they hold the note. */
function removeLegacySecrets() {
  for (const f of ["Claim.toml", "target/claim.gz"]) rmSync(resolve(CIRCUIT_DIR, f), { force: true });
}

/**
 * Local proof for the note at `index` of `leaves`. The note reaches zkwit on stdin, and
 * the witness inputs and witness live in a 0700 temp dir deleted before returning; only
 * the proof and public inputs are kept, in target/claim.
 */
export function proveLocal(w: { leaves: string[]; index: number; note: Note; recipient: string; tripwire: string }) {
  checkToolchain();
  removeLegacySecrets();
  run([tool("nargo"), "compile", "--silence-warnings"], CIRCUIT_DIR);
  const dir = mkdtempSync(join(tmpdir(), "decoy-zk-"));
  try {
    chmodSync(dir, 0o700);
    const toml = join(dir, "Claim.toml");
    const out = zkwit(
      ["prover", toml, String(w.index), w.recipient, w.tripwire, w.note.wasmHash],
      [w.note.nullifier, w.note.secret, ...w.leaves],
    );
    const root = /root ([0-9a-f]{64})/.exec(out)?.[1];
    if (!root) throw new Error(`zkwit printed no root: ${out}`);
    run([tool("noir-execute"), "--artifact-path", ARTIFACT, "--prover-file", toml, "--output-dir", dir, "--witness-name", "claim"], CIRCUIT_DIR);
    const proofDir = join(dir, "out");
    mkdirSync(proofDir);
    run([tool("bb"), "prove", "-t", "evm", "-b", ARTIFACT, "-w", join(dir, "claim.gz"), "-k", VK_PATH, "-o", proofDir], CIRCUIT_DIR);
    run([tool("bb"), "verify", "-t", "evm", "-k", VK_PATH, "-p", join(proofDir, "proof"), "-i", join(proofDir, "public_inputs")], CIRCUIT_DIR);
    const proof = readFileSync(join(proofDir, "proof"));
    const publicInputs = readFileSync(join(proofDir, "public_inputs"));
    mkdirSync(PUBLIC_OUT, { recursive: true });
    writeFileSync(join(PUBLIC_OUT, "proof"), proof);
    writeFileSync(join(PUBLIC_OUT, "public_inputs"), publicInputs);
    return { proof, publicInputs, root, nullifierHash: publicInputs.subarray(32, 64).toString("hex") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Proves the note against the newest root recorded before the Wasm hash was announced,
 * the only roots `claim_anon` accepts.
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
  // Leaf ledgers are not covered by the root check; the chain confirms where the set ends.
  const after = leaves[usable.length];
  if (after) {
    const at = (await read(claimer, "root_ledger", [sc.bytes(after.root)])) as number | undefined;
    if (at != null && at < announced) throw new Error(`leaf ${after.index} was recorded at ${at}, before the announcement: wrong ledger data`);
  }

  const p = proveLocal({ leaves: usable.map((l) => l.leaf), index, note, recipient, tripwire });
  if (p.root !== tip.root) throw new Error(`witness root ${p.root} differs from the on-chain root ${tip.root}`);
  return { ...p, index, anonymitySet: usable.length };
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

/** For every relayed claimer call: the relayer signs nothing but its own fee-paying envelope. */
export const relayerGuard =
  (claimer: string, relayer: string, label: string): AuthGuard =>
  (auth) =>
    assertRelayerSafe(auth, claimer, relayer, label);

/** Submits a claimer call from the relayer, refused if simulation wants any signature. */
export const relay = (relayer: Keypair, claimer: string, op: xdr.Operation, label: string) =>
  submit(relayer, op, label, relayerGuard(claimer, relayer.publicKey(), label));

export async function measure(source: string, op: xdr.Operation, label: string, authGuard?: AuthGuard): Promise<Measured> {
  const acct = await retry(() => server.getAccount(source));
  const tx = new TransactionBuilder(new Account(source, acct.sequenceNumber()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await retry(() => server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${label}: simulation failed: ${sim.error}`);
  authGuard?.(sim.result?.auth ?? []);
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
  authGuard?: AuthGuard,
): Promise<{ proof: TxProof; returnValue?: xdr.ScVal; measured: Measured }> {
  const m = await measure(source.publicKey(), op, label, authGuard);
  const r = await submit(source, op, label, authGuard);
  return { ...r, measured: m };
}
