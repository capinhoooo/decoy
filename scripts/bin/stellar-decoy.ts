#!/usr/bin/env bun
/**
 * `stellar decoy`: a Stellar CLI plugin for Decoy bounty hunters.
 * The CLI finds any `stellar-*` executable on PATH and passes its default
 * network and identity as STELLAR_NETWORK / STELLAR_ACCOUNT. All signing goes
 * through `stellar contract ...`, so keys never touch this script.
 *
 *   stellar decoy status                     fleet, bounty and status
 *   stellar decoy scaffold [dir]             copy the reference exploit crate to start from
 *   stellar decoy hunt --wasm <exploit.wasm> commit, deploy, wait a ledger, simulate, claim
 *   stellar decoy claim --exploit <C..>      reveal a commit made earlier by `hunt --no-claim`
 *   stellar decoy zk [--nullifier <hex>]     ZK claimer state: fleet, note tree, spent nullifier (reads only)
 *
 * Flags: --tripwire <C..> (else DECOY_TRIPWIRE, else proofs/testnet.json), --no-claim, --build-only,
 *   --claimer <C..> for `zk` (else DECOY_ZK_CLAIMER, else proofs/zk.json),
 *   --to <G|M|C|W..> pay the bounty to another address, such as an exchange deposit (claim_to, CAP-84).
 */
import { $ } from "bun";
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Address, Networks, StrKey, hash, xdr } from "@stellar/stellar-sdk";

const ROOT = resolve(import.meta.dir, "../..");
const STATE_DIR = resolve(process.env.DECOY_STATE_DIR ?? ".decoy");
const argv = Bun.argv.slice(2);
const cmd = argv[0];
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const has = (name: string) => argv.includes(`--${name}`);

function die(msg: string, code = 1): never {
  console.error(`stellar decoy: ${msg}`);
  process.exit(code);
}

const network = process.env.STELLAR_NETWORK ?? "testnet";
if (network !== "testnet") die("Decoy runs on testnet only (set `stellar network use testnet`)", 2);
const source = process.env.STELLAR_ACCOUNT;

function tripwireId(): string {
  const t =
    flag("tripwire") ??
    process.env.DECOY_TRIPWIRE ??
    (existsSync(join(ROOT, "proofs/testnet.json"))
      ? JSON.parse(readFileSync(join(ROOT, "proofs/testnet.json"), "utf8")).contracts?.tripwire
      : undefined);
  if (!t || !StrKey.isValidContract(t)) die("no tripwire: pass --tripwire C... or set DECOY_TRIPWIRE", 2);
  return t;
}

function claimerId(): string {
  const c =
    flag("claimer") ??
    process.env.DECOY_ZK_CLAIMER ??
    (existsSync(join(ROOT, "proofs/zk.json"))
      ? JSON.parse(readFileSync(join(ROOT, "proofs/zk.json"), "utf8")).contracts?.claimer
      : undefined);
  if (!c || !StrKey.isValidContract(c)) die("no ZK claimer: pass --claimer C... or set DECOY_ZK_CLAIMER", 2);
  return c;
}

/** `stellar contract invoke`; send=no simulates only. Returns stdout (JSON for reads). */
async function invoke(send: "no" | "yes", fn: string, args: string[] = [], id = tripwireId()) {
  const src = source ?? die("no identity: run `stellar keys use <name>` first", 2);
  const r = await $`stellar contract invoke --id ${id} --source-account ${src} --network ${network} --send=${send} -- ${fn} ${args}`
    .quiet()
    .nothrow();
  if (r.exitCode === 2) die(`malformed invocation of ${fn}; stopping`, 2);
  if (r.exitCode !== 0) {
    const err = r.stderr.toString();
    const code = /Error\(Contract, #(\d+)\)/.exec(err)?.[1];
    die(`${fn} failed${code ? ` with #${code} ${ERRORS[Number(code)] ?? ""}` : ""}\n${err.split("\n").slice(-4).join("\n")}`);
  }
  return r.stdout.toString().trim();
}

const ERRORS: Record<number, string> = {
  1: "NotArmed: the fleet is frozen or patching",
  3: "ProductionAlreadyBreached: someone drained production; call trip_breach",
  4: "NotBreached: your exploit did not lower the decoy's value per share",
  5: "GreedyExploit: your exploit also touched a production pool",
  10: "BountyUnfunded",
  13: "NoCommit: commit first (hunt does this for you)",
  14: "CommitTooFresh: wait one more ledger",
  18: "NotFirstCommit: another hunter committed to this wasm first",
  19: "NotWasmExploit: the exploit must be a wasm contract",
  302: "UnknownRoot: the claimer never recorded this note root",
  303: "NotAnnounced: announce the exploit's wasm hash first",
  304: "RootTooNew: your note must be committed before the announcement",
  305: "RecipientMismatch: the proof binds a different recipient",
  308: "NullifierUsed: this note already claimed",
  309: "ProofRejected: the ZK proof did not verify",
};

async function hunterAddress(): Promise<string> {
  const src = source ?? die("no identity: run `stellar keys use <name>` first", 2);
  if (StrKey.isValidEd25519PublicKey(src)) return src;
  return (await $`stellar keys public-key ${src}`.quiet().text()).trim();
}

/** Contract address `deployer` gets for `salt` (same derivation as the host). */
function contractIdFor(deployer: string, salt: Buffer): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

async function waitOneLedger() {
  const rpc = "https://soroban-testnet.stellar.org";
  const seq = async () =>
    (await fetch(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
    }).then((r) => r.json())).result.sequence as number;
  const start = await seq();
  while ((await seq()) <= start) await Bun.sleep(1_000);
}

function saveHunt(exploit: string, data: object) {
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(join(STATE_DIR, `${exploit}.json`), JSON.stringify(data, null, 2), { mode: 0o600 });
}

async function claim(hunter: string, exploit: string, salt: string) {
  const to = flag("to");
  const fn = to ? "claim_to" : "claim";
  const args = ["--hunter", hunter, "--exploit", exploit, "--salt", salt, ...(to ? ["--to", to] : [])];
  console.log(`simulating ${fn} (runs your exploit against the decoy, nothing is sent)...`);
  await invoke("no", fn, args);
  if (has("build-only")) {
    console.log("simulation passed. --build-only: sign and send it yourself:");
    console.log(`stellar contract invoke --id ${tripwireId()} --build-only -- ${fn} ${args.join(" ")}`);
    return;
  }
  await invoke("yes", fn, args);
  console.log(`claimed: bounty paid to ${to ?? hunter}, fleet frozen. stellar decoy status to see it.`);
}

switch (cmd) {
  case "status": {
    const status = await invoke("no", "status");
    const config = JSON.parse(await invoke("no", "config"));
    const fleet = JSON.parse(await invoke("no", "fleet"));
    console.log(`tripwire  ${tripwireId()}`);
    console.log(`status    ${status}`);
    console.log(`bounty    ${Number(config.bounty) / 1e7} (token ${config.bounty_token})`);
    console.log(`decoy     ${fleet[0]}`);
    console.log(`fleet     ${fleet.length} pools on tag "${config.tag}"`);
    break;
  }
  case "scaffold": {
    const dir = resolve(argv[1] ?? "decoy-exploit");
    if (existsSync(dir)) die(`${dir} exists`);
    cpSync(join(ROOT, "contracts/exploit-demo"), dir, { recursive: true });
    writeFileSync(
      join(dir, "Cargo.toml"),
      `[package]\nname = "decoy-exploit"\nversion = "0.1.0"\nedition = "2021"\n\n[lib]\ncrate-type = ["cdylib"]\n\n[dependencies]\nsoroban-sdk = "=30.0.0"\n\n[profile.release]\nopt-level = "z"\noverflow-checks = true\npanic = "abort"\nlto = true\ncodegen-units = 1\n`,
    );
    console.log(`scaffolded ${dir}. Edit src/lib.rs (run(target) must break only the decoy), then:`);
    console.log(`  cd ${dir} && stellar contract build && stellar decoy hunt --wasm target/wasm32v1-none/release/decoy_exploit.wasm`);
    break;
  }
  case "hunt": {
    const wasm = flag("wasm") ?? die("--wasm <exploit.wasm> is required", 2);
    if (!existsSync(wasm)) die(`${wasm} not found`, 2);
    const hunter = await hunterAddress();
    const deploySalt = randomBytes(32);
    const exploit = contractIdFor(hunter, deploySalt);
    const salt = randomBytes(32).toString("hex");
    // Commit BEFORE the exploit exists on chain: a copycat who sees the deploy commits too late.
    const commitment = JSON.parse(
      await invoke("no", "commitment_of", ["--hunter", hunter, "--exploit", exploit, "--salt", salt]),
    );
    // The wasm hash is bound to this hunter: copies of the same code cannot claim first.
    const wasmHash = Buffer.from(hash(readFileSync(wasm))).toString("hex");
    await invoke("yes", "commit", ["--hunter", hunter, "--commitment", commitment, "--wasm_hash", wasmHash]);
    saveHunt(exploit, { tripwire: tripwireId(), hunter, exploit, salt, committedAt: new Date().toISOString() });
    console.log(`committed for exploit ${exploit} (salt saved in ${STATE_DIR})`);
    const d = await $`stellar contract deploy --wasm ${wasm} --salt ${deploySalt.toString("hex")} --source-account ${source!} --network ${network}`
      .quiet()
      .nothrow();
    if (d.exitCode !== 0) die(`deploy failed:\n${d.stderr.toString().split("\n").slice(-4).join("\n")}`);
    console.log(`deployed exploit ${exploit}`);
    console.log("fund it now if your exploit needs tokens; run `stellar decoy claim --exploit " + exploit + "` when ready");
    if (has("no-claim")) break;
    await waitOneLedger();
    await claim(hunter, exploit, salt);
    break;
  }
  case "claim": {
    const exploit = flag("exploit") ?? die("--exploit <C..> is required", 2);
    const file = join(STATE_DIR, `${exploit}.json`);
    if (!existsSync(file)) die(`no saved commit for ${exploit} in ${STATE_DIR}`, 2);
    const h = JSON.parse(readFileSync(file, "utf8"));
    await claim(h.hunter, h.exploit, h.salt);
    break;
  }
  case "zk": {
    const n = flag("nullifier");
    if (n !== undefined && !/^[0-9a-f]{64}$/.test(n)) die("--nullifier must be 64 lowercase hex characters", 2);
    const claimer = claimerId();
    const tw = JSON.parse(await invoke("no", "tripwire", [], claimer));
    const status = await invoke("no", "status", [], tw);
    const versions = await invoke("no", "versions", [], tw);
    const notes = await invoke("no", "next_index", [], claimer);
    const root = await invoke("no", "latest_root", [], claimer);
    console.log(`claimer   ${claimer}`);
    console.log(`tripwire  ${tw}`);
    console.log(`status    ${status}`);
    console.log(`versions  ${versions}`);
    console.log(`notes     ${notes}`);
    console.log(`root      ${root}`);
    if (n !== undefined) {
      const spent = await invoke("no", "is_spent", ["--nullifier_hash", n], claimer);
      console.log(`nullifier ${n} ${spent === "true" ? "spent" : "unspent"}`);
    }
    console.log("claim anonymously with `bun run zk:claim` (see docs/zk-anonymous-claims.md)");
    break;
  }
  default:
    console.log(readFileSync(import.meta.path, "utf8").split("*/")[0].replace(/^#!.*\n\/\*\*?/, "").replace(/^ \* ?/gm, ""));
    process.exit(cmd ? 2 : 0);
}
