/**
 * Rebuilds the deployed contracts from the SEP-58 source archive inside the pinned
 * stellar-cli image, and compares each Wasm hash with proofs/testnet.json. Keyless.
 * Needs Docker; any host OS works because the build runs in the recorded image.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProofs } from "./lib/chain";
import { ARCHIVE_DIR, IMAGE, buildFromArchive, packSource } from "./release";

const proofs = readProofs();
const release = proofs?.release;
if (!release) throw new Error("proofs/testnet.json has no SEP-58 release: this deployment predates it");
if (release.image !== IMAGE) console.log(`note   proofs name ${release.image}, this script pins ${IMAGE}`);

const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");
let failed = 0;
const check = (ok: boolean, label: string, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "DIFF"}   ${label.padEnd(14)} ${detail}`);
};

const archive = join(ARCHIVE_DIR, release.archive);
check(existsSync(archive) && sha(archive) === release.sha256, "source archive", `${release.archive} ${release.sha256}`);

// Informational: has contracts/ changed since the release was packed?
const scratch = mkdtempSync(join(tmpdir(), "decoy-repack-"));
const repacked = packSource(join(scratch, "repack.tar.gz"));
rmSync(scratch, { recursive: true, force: true });
console.log(`info   contracts/ ${repacked === release.sha256 ? "packs to the same archive" : `changed since the release (packs to ${repacked.slice(0, 12)}…)`}`);

const out = mkdtempSync(join(tmpdir(), "decoy-rebuild-"));
const rebuilt = buildFromArchive(archive, release.sha256, release.uri ?? null, out);
rmSync(out, { recursive: true, force: true });
for (const [name, hash] of Object.entries(rebuilt)) {
  const want = proofs.wasm?.[name];
  if (!want) continue;
  check(hash === want, name, hash === want ? hash : `${hash}  want ${want}`);
}
console.log(`\nIndependent check with the official plugin:\n  stellar contract verify --id ${proofs.contracts.tripwire} --network testnet`);
process.exit(failed ? 1 : 0);
