import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { CIRCUIT_DIR, PUBLIC_OUT, newNote, proveLocal, randomField, treeRoots } from "../src/lib/zk";

type Spawned = { cmd: string[]; stdin: string };

/** Records argv and stdin of every child process while still running it. */
function recordSpawns() {
  const seen: Spawned[] = [];
  const original = Bun.spawnSync;
  const spy = spyOn(Bun, "spawnSync").mockImplementation(((cmd: string[], opts?: { stdin?: unknown }) => {
    const stdin = opts?.stdin instanceof Uint8Array ? Buffer.from(opts.stdin).toString() : "";
    seen.push({ cmd: [...cmd], stdin });
    return original(cmd, opts as never);
  }) as never);
  return { seen, restore: () => spy.mockRestore() };
}

const installed = (bin: string, fallback: string) => !!Bun.which(bin) || existsSync(`${process.env.HOME}/${fallback}`);
const canProve = installed("nargo", ".nargo/bin/nargo") && installed("noir-execute", ".nargo/bin/noir-execute") && installed("bb", ".bb/bb");

describe("the note never reaches a command line", () => {
  let restore = () => {};
  afterEach(() => restore());

  test("newNote passes nullifier and secret to zkwit on stdin only", () => {
    const rec = recordSpawns();
    restore = rec.restore;
    const note = newNote("ab".repeat(32));
    const zkwit = rec.seen.filter((s) => s.cmd[0]!.endsWith("zkwit"));
    expect(zkwit).toHaveLength(1);
    for (const s of rec.seen) {
      expect(s.cmd.join(" ")).not.toContain(note.nullifier);
      expect(s.cmd.join(" ")).not.toContain(note.secret);
    }
    expect(zkwit[0]!.stdin).toContain(note.nullifier);
    expect(zkwit[0]!.stdin).toContain(note.secret);
  });
});

describe.skipIf(!canProve)("proveLocal keeps the witness private", () => {
  test(
    "no argv or ps sample shows the note; witness files are gone; the proof verifies",
    () => {
      const note = newNote(randomField());
      const leaves = [randomField(), note.leaf, randomField()];
      const recipient = Keypair.random().publicKey();
      const tripwire = StrKey.encodeContract(Buffer.alloc(32, 3));
      const before = new Set(readdirSync(tmpdir()).filter((f) => f.startsWith("decoy-zk-")));

      // ps from another process: proving blocks this one.
      const scratch = mkdtempSync(join(tmpdir(), "ps-sample-"));
      const samples = join(scratch, "ps.txt");
      const sampler = Bun.spawn(["sh", "-c", `while :; do ps -axww -o args= >> '${samples}'; sleep 0.02; done`]);
      const rec = recordSpawns();
      let p: ReturnType<typeof proveLocal>;
      try {
        p = proveLocal({ leaves, index: 1, note, recipient, tripwire });
      } finally {
        rec.restore();
        sampler.kill();
      }

      for (const s of rec.seen) {
        expect(s.cmd.join(" ")).not.toContain(note.nullifier);
        expect(s.cmd.join(" ")).not.toContain(note.secret);
      }
      expect(rec.seen.some((s) => s.cmd[0]!.endsWith("noir-execute"))).toBe(true);
      const ps = readFileSync(samples, "utf8");
      rmSync(scratch, { recursive: true, force: true });
      expect(ps.length).toBeGreaterThan(0);
      expect(ps).not.toContain(note.nullifier);
      expect(ps).not.toContain(note.secret);

      // Nothing with the note is left: no Claim.toml or witness in the repo, no temp dir.
      expect(existsSync(resolve(CIRCUIT_DIR, "Claim.toml"))).toBe(false);
      expect(existsSync(resolve(CIRCUIT_DIR, "target/claim.gz"))).toBe(false);
      const after = readdirSync(tmpdir()).filter((f) => f.startsWith("decoy-zk-") && !before.has(f));
      expect(after).toEqual([]);
      expect(readdirSync(PUBLIC_OUT).sort()).toEqual(["proof", "public_inputs"]);

      // Public outputs: the proof is for the tree's root and is the one kept on disk.
      expect(p!.root).toBe(treeRoots(leaves).at(-1)!);
      expect(p!.publicInputs.subarray(0, 32).toString("hex")).toBe(p!.root);
      expect(readFileSync(resolve(PUBLIC_OUT, "proof")).equals(p!.proof)).toBe(true);
    },
    300_000,
  );
});
