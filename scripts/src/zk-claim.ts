/**
 * Hunter tool for anonymous claims through the ZK claimer.
 *
 *   bun run zk:claim note <exploit.wasm | wasm-hash>   new note, saved to .decoy-zk-note.json
 *   bun run zk:claim commit                            commit the note's leaf (hunter key)
 *   bun run zk:claim announce                          announce the Wasm hash (relayer key), before uploading it
 *   bun run zk:claim upload <exploit.wasm>             upload the exploit Wasm (relayer key), after announcing
 *   bun run zk:claim deploy                            claimer deploys the uploaded exploit (relayer key)
 *   bun run zk:claim claim <recipient> [--send]        witness, bb prove, simulate; --send submits (relayer pays)
 *
 * Claimer and tripwire come from PROOFS_PATH (proofs/zk.json or proofs/zk-hunter.json),
 * or CLAIMER_ID, TRIPWIRE_ID and FROM_LEDGER (the claimer's deploy ledger). Keys come
 * from KEYS_PATH. Only `commit` uses the hunter's account; every later step goes through
 * the relayer so the hunter's account never touches the bug. The relayer refuses any
 * claimer call whose simulation asks for a signature. Leaves come from RPC, or from
 * DECOY_API once RPC retention has passed, and are checked against the on-chain root.
 * Fund the exploit from capital that is not linked to you.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Operation, scValToNative } from "@stellar/stellar-sdk";
import { basename } from "node:path";
import { KEYS, PROOFS, explorer, invoke, loadKeys, read, readProofs, sc, server, submit, writeProofs, type TxProof } from "./lib/chain";
import { claimOp, envelopeSize, loadNote, measure, newNote, prove, relay, relayerGuard, saveNote } from "./lib/zk";

// Run directly, chain.ts would fall back to the main fleet's keys and proofs/testnet.json.
const ZK_PROOFS = ["zk.json", "zk-hunter.json"];
if (!ZK_PROOFS.includes(basename(PROOFS))) throw new Error(`PROOFS_PATH must point at proofs/zk.json or proofs/zk-hunter.json, not ${PROOFS}`);
if (basename(KEYS) !== ".decoy-zk-keys.json") throw new Error(`KEYS_PATH must point at .decoy-zk-keys.json, not ${KEYS}`);

const [cmd, ...args] = process.argv.slice(2);
const proofs = readProofs();
const claimer: string | undefined = process.env.CLAIMER_ID ?? proofs?.contracts?.claimer;
const tripwire: string | undefined = process.env.TRIPWIRE_ID ?? proofs?.contracts?.tripwire;
const fromLedger = Number(process.env.FROM_LEDGER ?? proofs?.claimerDeployLedger ?? 0);

function usage(): never {
  console.error(readFileSync(import.meta.path, "utf8").split("*/")[0]!.replace(/^\/\*\*?|^ \* ?/gm, ""));
  process.exit(2);
}
/** Like every script here, keep what was sent next to the ZK fleet's proofs. */
function record(p: TxProof, extra: Record<string, unknown> = {}) {
  const now = readProofs();
  if (!now) return;
  writeProofs({ ...now, ...extra, transactions: [...(now.transactions ?? []), p] });
  console.log(`  recorded in proofs/${basename(PROOFS)}`);
}
function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === null || v === "") throw new Error(`missing ${what}`);
  return v;
}

switch (cmd) {
  case "note": {
    const arg = need(args[0], "exploit wasm path or hash");
    const wasmHash = existsSync(arg) ? createHash("sha256").update(readFileSync(arg)).digest("hex") : arg.replace(/^0x/, "");
    if (!/^[0-9a-f]{64}$/.test(wasmHash)) throw new Error("not a 32-byte hex hash or a readable file");
    const note = newNote(wasmHash);
    saveNote(note);
    console.log(`note saved (keep it private). wasm ${wasmHash}\nleaf ${note.leaf}`);
    break;
  }
  case "commit": {
    const { hunter } = await loadKeys(["hunter"]);
    const note = loadNote();
    const r = await submit(hunter!, invoke(need(claimer, "claimer"), "commit", [sc.bytes(note.leaf)]), "commit note leaf");
    record(r.proof);
    break;
  }
  case "announce": {
    const { relayer } = await loadKeys(["relayer"]);
    const note = loadNote();
    const r = await relay(relayer!, need(claimer, "claimer"), invoke(claimer!, "announce", [sc.bytes(note.wasmHash)]), "announce wasm hash");
    record(r.proof);
    console.log(`exploit address ${r.returnValue ? scValToNative(r.returnValue) : "?"}: upload its Wasm now, then deploy`);
    break;
  }
  case "upload": {
    const wasm = readFileSync(need(args[0], "exploit wasm path"));
    const note = loadNote();
    if (createHash("sha256").update(wasm).digest("hex") !== note.wasmHash) throw new Error("this Wasm is not the one the note commits to");
    if ((await read(need(claimer, "claimer"), "announced_at", [sc.bytes(note.wasmHash)])) == null) {
      throw new Error("announce first: uploading reveals the Wasm hash");
    }
    const { relayer } = await loadKeys(["relayer"]);
    const r = await submit(relayer!, Operation.uploadContractWasm({ wasm }), "upload exploit wasm");
    record(r.proof);
    break;
  }
  case "deploy": {
    const { relayer } = await loadKeys(["relayer"]);
    const note = loadNote();
    const r = await relay(relayer!, need(claimer, "claimer"), invoke(claimer!, "deploy_exploit", [sc.bytes(note.wasmHash)]), "claimer deploys exploit");
    record(r.proof);
    console.log(`exploit ${await read(claimer!, "exploit_of", [sc.bytes(note.wasmHash)])}: fund it before claiming`);
    break;
  }
  case "claim": {
    const recipient = need(args[0], "recipient address (G or C)");
    const recipientExistedBefore = recipient.startsWith("G") ? await server.getAccount(recipient).then(() => true, () => false) : null;
    const { relayer } = await loadKeys(["relayer"]);
    const note = loadNote();
    const c = await prove({ claimer: need(claimer, "claimer"), tripwire: need(tripwire, "tripwire"), recipient, note, fromLedger });
    console.log(`proved leaf ${c.index} of an anonymity set of ${c.anonymitySet}, root ${c.root.slice(0, 12)}, nullifier hash ${c.nullifierHash.slice(0, 12)}`);
    const op = claimOp(claimer!, c, recipient, note.wasmHash);
    const guard = relayerGuard(claimer!, relayer!.publicKey(), "claim_anon");
    await measure(relayer!.publicKey(), op, "claim_anon (simulation)", guard);
    if (!args.includes("--send")) {
      console.log("simulation passed; rerun with --send to submit");
      break;
    }
    const r = await submit(relayer!, op, "claim_anon", guard);
    console.log(`claimed: ${explorer("tx", r.proof.hash)} (envelope ${envelopeSize(r.proof)} B)`);
    console.log(`tripwire status ${JSON.stringify(await read(tripwire!, "status"))}`);
    if (proofs) {
      const run = {
        tripwire,
        claimer,
        recipient,
        recipientExistedBefore,
        wasmHash: note.wasmHash,
        exploit: await read(claimer!, "exploit_of", [sc.bytes(note.wasmHash)]),
        root: c.root,
        nullifierHash: c.nullifierHash,
        anonymitySet: c.anonymitySet,
        claimTx: r.proof,
      };
      record(r.proof, { hunterRuns: [...(readProofs()?.hunterRuns ?? []), run] });
    }
    break;
  }
  default:
    usage();
}
