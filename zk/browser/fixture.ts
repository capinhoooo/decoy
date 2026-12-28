// Writes zk/anon_claim_contract/fixtures/bbjs.proof: the sample claim proved by bb.js on its
// Wasm backend, for the claimer test `a_bbjs_proof_claims_like_the_cli_proof`.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SAMPLE, sampleClaim } from "./src/fixtures";
import { Prover, witnessInputs } from "./src/zk-browser-proof";

const ZK = resolve(import.meta.dir, "..");
const FIXTURES = join(ZK, "anon_claim_contract/fixtures");
const prover = await Prover.create(JSON.parse(readFileSync(join(ZK, "anon_claim/target/anon_claim.json"), "utf8")), { wasm: true, threads: 1 });
try {
  const { note, leaves } = await sampleClaim(prover.hasher, readFileSync(join(FIXTURES, "exploit.wasm")));
  const w = await witnessInputs(prover.hasher, { leaves, index: SAMPLE.hunterIndex, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire });
  const p = await prover.prove(w.inputs);
  if (!Buffer.from(p.publicInputs).equals(readFileSync(join(FIXTURES, "public_inputs")))) throw new Error("public inputs differ from fixtures/public_inputs");
  if (!(await prover.verify(p))) throw new Error("bb.js rejects its own proof");
  writeFileSync(join(FIXTURES, "bbjs.proof"), p.proof);
  console.log(`wrote fixtures/bbjs.proof (${p.proof.length} B)`);
} finally {
  await prover.destroy();
}
