// bb.js forced onto its Wasm backend, the code path the browser runs, checked against the
// bb CLI, the claimer's fixtures, zkwit and the testnet run in proofs/zk.json.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { InputMap } from "@noir-lang/noir_js";
import { Keypair } from "@stellar/stellar-sdk";
import { SAMPLE, leafBytes, sampleClaim, testnetRun } from "../src/fixtures";
import { Prover, SRS_POINTS, addressField, fromHex, randomField, toHex, witnessInputs, type Bytes32 } from "../src/zk-browser-proof";

const ZK = resolve(import.meta.dir, "../..");
const FIXTURES = join(ZK, "anon_claim_contract/fixtures");
const ARTIFACT = join(ZK, "anon_claim/target/anon_claim.json");
const BB = process.env.BB ?? join(process.env.HOME!, ".bb/bb");
const ZKWIT = join(ZK, "anon_claim_contract/target/witness/examples/zkwit");

let prover: Prover;
const tmp = mkdtempSync(join(tmpdir(), "zk-browser-"));

beforeAll(async () => {
  if (!existsSync(ARTIFACT)) throw new Error("run `bun run compile` (nargo 1.0.0) first");
  prover = await Prover.create(JSON.parse(readFileSync(ARTIFACT, "utf8")), { wasm: true, threads: 1 });
});
afterAll(async () => {
  await prover?.destroy();
  rmSync(tmp, { recursive: true, force: true });
});

function run(cmd: string[], stdin?: string) {
  const r = Bun.spawnSync(cmd, { stdin: stdin === undefined ? "ignore" : Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });
  return { ok: r.exitCode === 0, out: r.stdout.toString() + r.stderr.toString() };
}

function bbVerify(proof: Uint8Array, publicInputs: Uint8Array) {
  const p = join(tmp, `proof-${Math.random().toString(36).slice(2)}`);
  writeFileSync(p, proof);
  writeFileSync(`${p}.pi`, publicInputs);
  return run([BB, "verify", "-t", "evm", "-k", join(FIXTURES, "vk"), "-p", p, "-i", `${p}.pi`]);
}

/** Prover.toml as the flat map noir_js takes. */
function parseToml(s: string): InputMap {
  const out: InputMap = {};
  for (const line of s.split("\n")) {
    const m = /^(\w+) = (.*)$/.exec(line);
    if (m) out[m[1]!] = JSON.parse(m[2]!);
  }
  return out;
}

describe("verification key", () => {
  test("bb.js computes the vk the claimer compiles in, byte for byte", async () => {
    const vk = await prover.verificationKey();
    expect(vk.length).toBe(1888);
    expect(Buffer.from(vk).equals(readFileSync(join(FIXTURES, "vk")))).toBe(true);
  });
});

describe("sample claim (tests/common)", () => {
  test("JS hashing reproduces zk/anon_claim/Prover.toml exactly", async () => {
    const { note, leaves } = await sampleClaim(prover.hasher, readFileSync(join(FIXTURES, "exploit.wasm")));
    const w = await witnessInputs(prover.hasher, { leaves, index: SAMPLE.hunterIndex, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire });
    expect(w.inputs).toEqual(parseToml(readFileSync(join(ZK, "anon_claim/Prover.toml"), "utf8")));
  });

  test("proof has the bb CLI layout, the fixture's public inputs, and bb verify -t evm accepts it", async () => {
    const { note, leaves } = await sampleClaim(prover.hasher, readFileSync(join(FIXTURES, "exploit.wasm")));
    const w = await witnessInputs(prover.hasher, { leaves, index: SAMPLE.hunterIndex, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire });
    const t = performance.now();
    const p = await prover.prove(w.inputs);
    console.log(`execute + prove (Wasm, 1 thread): ${(performance.now() - t).toFixed(0)} ms`);
    expect(p.proof.length).toBe(readFileSync(join(FIXTURES, "zk.proof")).length);
    expect(p.proof.length).toBe(7616);
    expect(Buffer.from(p.publicInputs).equals(readFileSync(join(FIXTURES, "public_inputs")))).toBe(true);
    expect(await prover.verify(p)).toBe(true);
    const cli = bbVerify(p.proof, p.publicInputs);
    expect(cli.out).toContain("Proof verified successfully");
    expect(cli.ok).toBe(true);

    for (const at of [100, 3808, 7576]) {
      const bad = p.proof.slice();
      bad[at]! ^= 1;
      // bb.js throws on a byte that breaks point decoding and returns false otherwise.
      expect(await prover.verify({ proof: bad, publicInputs: p.publicInputs }).catch(() => false)).toBe(false);
      expect(bbVerify(bad, p.publicInputs).ok).toBe(false);
    }
    const otherRecipient = p.publicInputs.slice();
    otherRecipient.set(await addressField(Keypair.random().publicKey()), 64);
    expect(bbVerify(p.proof, otherRecipient).ok).toBe(false);
  });

  test("a wrong witness never reaches the prover", async () => {
    const { note, leaves } = await sampleClaim(prover.hasher, readFileSync(join(FIXTURES, "exploit.wasm")));
    const args = { leaves, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire };
    await expect(witnessInputs(prover.hasher, { ...args, index: 1 })).rejects.toThrow("not the leaf at index 1");
    const w = await witnessInputs(prover.hasher, { ...args, index: SAMPLE.hunterIndex });
    await expect(prover.prove({ ...w.inputs, root: `0x${"00".repeat(31)}01` })).rejects.toThrow();
    await expect(prover.prove({ ...w.inputs, path_bits: (w.inputs.path_bits as string[]).map((b, i) => (i === 3 ? "2" : b)) })).rejects.toThrow();
  });
});

// bb keeps the SRS it downloaded here; a site would serve the same 4 MiB prefix itself.
const BB_CRS = join(process.env.HOME!, ".bb-crs");
test.skipIf(!existsSync(join(BB_CRS, "bn254_g1_compressed.dat")))("a self-hosted SRS proves without Aztec's CDN", async () => {
  const srs = {
    g1Compressed: new Uint8Array(readFileSync(join(BB_CRS, "bn254_g1_compressed.dat")).subarray(0, SRS_POINTS * 32)),
    g2: new Uint8Array(readFileSync(join(BB_CRS, "bn254_g2.dat"))),
  };
  const own = await Prover.create(prover.circuit, { wasm: true, threads: 1, srs });
  try {
    expect(Buffer.from(await own.verificationKey()).equals(readFileSync(join(FIXTURES, "vk")))).toBe(true);
    const { note, leaves } = await sampleClaim(own.hasher, readFileSync(join(FIXTURES, "exploit.wasm")));
    const w = await witnessInputs(own.hasher, { leaves, index: SAMPLE.hunterIndex, note, recipient: SAMPLE.recipient, tripwire: SAMPLE.tripwire });
    const p = await own.prove(w.inputs);
    expect(bbVerify(p.proof, p.publicInputs).ok).toBe(true);
  } finally {
    await own.destroy();
  }
});

describe("testnet run (proofs/zk.json)", () => {
  const r = testnetRun(JSON.parse(readFileSync(join(ZK, "../proofs/zk.json"), "utf8")));
  const pi = (i: number) => toHex(r.claimPublicInputs.subarray(i * 32, i * 32 + 32));

  test("JS roots equal the roots the claimer recorded after each of the 3 commits", async () => {
    expect(r.commits.map((c) => c.index)).toEqual([0, 1, 2]);
    const roots = await prover.hasher.roots(leafBytes(r));
    expect(roots.map(toHex)).toEqual(r.commits.map((c) => c.root));
    expect(toHex(roots.at(-1)!)).toBe(pi(0));
  });

  test("JS address_field of the G recipient and the C tripwire equals what claim_anon checked", async () => {
    expect(r.recipient.startsWith("G") && r.tripwire.startsWith("C")).toBe(true);
    expect(toHex(await addressField(r.recipient))).toBe(pi(2));
    expect(toHex(await addressField(r.tripwire))).toBe(pi(3));
  });

  test.skipIf(!existsSync(ZKWIT))("zkwit agrees: roots of the testnet leaves, and a full witness for a G and a C address", async () => {
    const leaves = leafBytes(r);
    const roots = run([ZKWIT, "roots"], leaves.map(toHex).join("\n") + "\n");
    expect(roots.ok).toBe(true);
    expect(roots.out.trim().split("\n")).toEqual(r.commits.map((c) => c.root));

    // A throwaway note appended to the testnet leaves; nothing here is a real secret.
    const note = { nullifier: randomField(), secret: randomField(), wasmHash: fromHex(pi(4).slice(32) + pi(5).slice(32)) };
    const all: Bytes32[] = [...leaves, await prover.hasher.leaf(note.nullifier, note.secret, note.wasmHash)];
    for (const [recipient, tripwire] of [
      [r.recipient, r.tripwire],
      [r.tripwire, Keypair.random().publicKey()],
    ] as const) {
      const toml = join(tmp, `Claim-${Math.random().toString(36).slice(2)}.toml`);
      const out = run(
        [ZKWIT, "prover", toml, String(all.length - 1), recipient, tripwire, toHex(note.wasmHash)],
        [note.nullifier, note.secret, ...all].map(toHex).join("\n") + "\n",
      );
      expect(out.ok).toBe(true);
      const w = await witnessInputs(prover.hasher, { leaves: all, index: all.length - 1, note, recipient, tripwire });
      expect(w.inputs).toEqual(parseToml(readFileSync(toml, "utf8")));
    }
  });
});
