/**
 * SEP-58 release build of the deployed contracts. Packs contracts/ into a byte-
 * reproducible archive, then builds each deployed package from that archive inside
 * the pinned official stellar-cli image, recording bldimg, bldopt and source_sha256
 * in the Wasm's contractmetav0, so `stellar contract verify` can rebuild it anywhere.
 * Outputs replace the local builds in contracts/target/wasm32v1-none/release.
 */
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, WASM_DIR } from "./lib/chain";

/** stellar-cli 30.1.0, linux/arm64 single-arch manifest; its toolchain is rustc 1.100.1. */
export const IMAGE =
  "docker.io/stellar/stellar-cli@sha256:33c46c03846bbf339ad3e9536e99001cbff208b0bf4254a1044c6093ace42a13";
export const PACKAGES = ["tripwire", "pool-v1", "pool-v2", "pool-frozen"] as const;
export const ARCHIVE_DIR = join(ROOT, "proofs", "source");
const PREFIX = "decoy-contracts";

function sh(cmd: string[], cwd = ROOT): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) {
    process.stderr.write(r.stderr);
    throw new Error(`${cmd.slice(0, 4).join(" ")} exited with ${r.exitCode}`);
  }
  return r.stdout.toString();
}

/**
 * Files git would ship under contracts/, so a fresh clone packs the same bytes.
 * Docs are left out: the README lists these very hashes, so it cannot be an input.
 */
export function sourceFiles(): string[] {
  const tracked = sh(["git", "ls-files", "-co", "--exclude-standard", "contracts"]).split("\n");
  return [...new Set(tracked.filter((f) => f && !f.endsWith(".md")))].sort();
}

/** GNU tar in the pinned image with fixed order, times, owners and modes, then gzip -n. */
export function packSource(out: string): string {
  const work = join(ROOT, "contracts", "target", "sep58-pack");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, PREFIX), { recursive: true });
  const files = sourceFiles();
  for (const f of files) {
    const rel = f.slice("contracts/".length);
    mkdirSync(join(work, PREFIX, rel, ".."), { recursive: true });
    copyFileSync(join(ROOT, f), join(work, PREFIX, rel));
  }
  writeFileSync(join(work, "files.txt"), files.map((f) => `${PREFIX}/${f.slice("contracts/".length)}`).join("\n") + "\n");
  sh(
    [
      "docker", "run", "--rm", "-v", `${work}:/work`, "-w", "/work", "--entrypoint", "sh", IMAGE, "-c",
      "tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u+rw,go-w,a+rX --format=gnu " +
        "-cf - -T files.txt | gzip -n -9 > out.tar.gz",
    ],
    work,
  );
  copyFileSync(join(work, "out.tar.gz"), out);
  rmSync(work, { recursive: true, force: true });
  return createHash("sha256").update(readFileSync(out)).digest("hex");
}

/** Builds every deployed package from the archive in one container, one `contract build` each. */
export function buildFromArchive(archive: string, sha: string, uri: string | null, outDir: string) {
  const work = join(ROOT, "contracts", "target", "sep58-build");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  sh(["tar", "xzf", archive, "-C", work]);
  const toolchain = sh(["docker", "run", "--rm", "--entrypoint", "rustup", IMAGE, "default"]).split(" ")[0]!.trim();
  const builds = PACKAGES.map((p) =>
    [
      "stellar contract build --locked", `--package ${p}`,
      `--meta bldimg=${IMAGE}`, "--meta bldopt=--locked", `--meta bldopt=--package=${p}`,
      `--meta source_sha256=${sha}`, uri ? `--meta source_uri=${uri}` : "",
    ].join(" "),
  ).join(" && ");
  console.log(`building ${PACKAGES.join(", ")} in ${IMAGE.slice(0, 40)}… with ${toolchain} (slow on first run)`);
  sh(
    [
      "docker", "run", "--rm", "-v", `${join(work, PREFIX)}:/source`, "-e", `RUSTUP_TOOLCHAIN=${toolchain}`,
      "--entrypoint", "sh", IMAGE, "-c", builds,
    ],
    work,
  );
  mkdirSync(outDir, { recursive: true });
  const hashes: Record<string, string> = {};
  for (const p of PACKAGES) {
    const name = p.replace(/-/g, "_");
    const src = join(work, PREFIX, "target", "wasm32v1-none", "release", `${name}.wasm`);
    hashes[name] = createHash("sha256").update(readFileSync(src)).digest("hex");
    copyFileSync(src, join(outDir, `${name}.wasm`));
  }
  rmSync(work, { recursive: true, force: true });
  return hashes;
}

if (import.meta.main) {
  mkdirSync(ARCHIVE_DIR, { recursive: true });
  const tmp = join(ARCHIVE_DIR, "pending.tar.gz");
  const sha = packSource(tmp);
  const file = `${PREFIX}-${sha.slice(0, 12)}.tar.gz`;
  copyFileSync(tmp, join(ARCHIVE_DIR, file));
  rmSync(tmp);
  const repo = process.env.SOURCE_REPO ?? "capinhoooo/decoy";
  const uri = `https://raw.githubusercontent.com/${repo}/main/proofs/source/${file}`;
  console.log(`source  ${file}\nsha256  ${sha}\nuri     ${uri}`);
  const hashes = buildFromArchive(join(ARCHIVE_DIR, file), sha, uri, WASM_DIR);
  writeFileSync(join(ARCHIVE_DIR, "release.json"), JSON.stringify({ image: IMAGE, archive: file, sha256: sha, uri, wasm: hashes }, null, 2) + "\n");
  for (const [k, v] of Object.entries(hashes)) console.log(`${k.padEnd(12)} ${v}`);
}
