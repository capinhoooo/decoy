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
 *
 * Flags: --tripwire <C..> (else DECOY_TRIPWIRE, else proofs/testnet.json), --no-claim, --build-only.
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

/** `stellar contract invoke`; send=no simulates only. Returns stdout (JSON for reads). */
async function invoke(send: "no" | "yes", fn: string, args: string[] = []) {
  const src = source ?? die("no identity: run `stellar keys use <name>` first", 2);
  const r = await $`stellar contract invoke --id ${tripwireId()} --source-account ${src} --network ${network} --send=${send} -- ${fn} ${args}`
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
  const args = ["--hunter", hunter, "--exploit", exploit, "--salt", salt];
  console.log("simulating claim (runs your exploit against the decoy, nothing is sent)...");
  await invoke("no", "claim", args);
  if (has("build-only")) {
    console.log("simulation passed. --build-only: sign and send it yourself:");
    console.log(`stellar contract invoke --id ${tripwireId()} --build-only -- claim ${args.join(" ")}`);
    return;
  }
  await invoke("yes", "claim", args);
  console.log(`claimed: bounty paid to ${hunter}, fleet frozen. stellar decoy status to see it.`);
}

