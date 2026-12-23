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

