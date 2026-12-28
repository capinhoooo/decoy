// Runs the Node test's checks in the browser and leaves the result on window.__zk for e2e/headless.mjs.
import initACVM from "@noir-lang/acvm_js";
import initNoirC from "@noir-lang/noirc_abi";
import acvmWasm from "@noir-lang/acvm_js/web/acvm_js_bg.wasm?url";
import noircWasm from "@noir-lang/noirc_abi/web/noirc_abi_wasm_bg.wasm?url";
import circuit from "../../anon_claim/target/anon_claim.json";
import exploitUrl from "../../anon_claim_contract/fixtures/exploit.wasm?url";
import vkUrl from "../../anon_claim_contract/fixtures/vk?url";
import piUrl from "../../anon_claim_contract/fixtures/public_inputs?url";
import proofs from "../../../proofs/zk.json";
import { SAMPLE, leafBytes, sampleClaim, testnetRun } from "../src/fixtures";
import { Prover, addressField, toHex, witnessInputs } from "../src/zk-browser-proof";

const log = document.getElementById("log")!;
const say = (s: string) => (log.textContent += `\n${s}`);
const bytes = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const ms = (t: number) => Math.round(performance.now() - t);

async function main() {
  const q = new URLSearchParams(location.search);
  const threads = Number(q.get("threads") ?? (crossOriginIsolated ? navigator.hardwareConcurrency : 1));
  const timings: Record<string, number> = {};
  let t = performance.now();
  await Promise.all([initACVM({ module_or_path: fetch(acvmWasm) }), initNoirC({ module_or_path: fetch(noircWasm) })]);
  timings.noirWasmInit = ms(t);

  t = performance.now();
  // ?crs=self loads the SRS from this origin (e2e/headless.mjs serves it) instead of Aztec's CDN.
  const srs = q.get("crs") === "self" ? { g1Compressed: await bytes("./crs/g1_compressed.dat"), g2: await bytes("./crs/g2.dat") } : undefined;
  const prover = await Prover.create(circuit as any, { threads, srs, logger: q.has("debug") ? console.log : undefined });
  timings.bbInit = ms(t);
  try {
    t = performance.now();
    const vk = await prover.verificationKey();
    timings.vk = ms(t);
    const vkMatches = toHex(vk) === toHex(await bytes(vkUrl));

    t = performance.now();
    const { note, leaves } = await sampleClaim(prover.hasher, await bytes(exploitUrl));
    const w = await witnessInputs(prover.hasher, { leaves, index: SAMPLE.hunterIndex, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire });
    timings.witness = ms(t);

    const proves: number[] = [];
    let p;
    for (let i = 0; i < Number(q.get("runs") ?? 3); i++) {
      t = performance.now();
      p = await prover.prove(w.inputs);
      proves.push(ms(t));
    }
    t = performance.now();
    const verified = await prover.verify(p!);
    timings.verify = ms(t);

    const run = testnetRun(proofs);
    const roots = (await prover.hasher.roots(leafBytes(run))).map(toHex);
    const pi = (i: number) => toHex(run.claimPublicInputs.subarray(i * 32, i * 32 + 32));

    const result = {
      ok: true,
      crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
      threads,
      timings,
      proveMs: proves,
      vkMatches,
      publicInputsMatch: toHex(p!.publicInputs) === toHex(await bytes(piUrl)),
      verified,
      proofBytes: p!.proof.length,
      proofHex: toHex(p!.proof),
      publicInputsHex: toHex(p!.publicInputs),
      testnetRootsMatch: JSON.stringify(roots) === JSON.stringify(run.commits.map((c) => c.root)),
      recipientFieldMatch: toHex(await addressField(run.recipient)) === pi(2),
      tripwireFieldMatch: toHex(await addressField(run.tripwire)) === pi(3),
      jsHeapMB: Math.round(((performance as any).memory?.usedJSHeapSize ?? 0) / 2 ** 20),
    };
    (window as any).__zk = result;
    say(JSON.stringify({ ...result, proofHex: `${result.proofHex.slice(0, 16)}...` }, null, 1));
  } finally {
    await prover.destroy();
  }
}

main().catch((e) => {
  (window as any).__zk = { ok: false, error: String(e?.stack ?? e) };
  say(`error: ${e?.stack ?? e}`);
});
