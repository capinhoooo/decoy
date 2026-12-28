// Serves dist/ under several header sets, runs page/main.ts in headless Chromium and checks
// each browser-made proof with `bb verify -t evm` against the claimer's vk.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { chromium } from "playwright";

const HERE = resolve(import.meta.dirname, "..");
const DIST = join(HERE, "dist");
const VK = resolve(HERE, "../anon_claim_contract/fixtures/vk");
const BB = process.env.BB ?? join(process.env.HOME, ".bb/bb");
const CRS = "https://crs.aztec-cdn.foundation https://crs.aztec-labs.com";

// web/security-headers.ts in production, with the default API and RPC origins.
const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://stellar.creit.tech",
  "font-src 'self' data:",
  "connect-src 'self' http://localhost:3700 https://soroban-testnet.stellar.org https://horizon-testnet.stellar.org",
  "frame-src https://albedo.link",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];
const withCsp = (edits) => WEB_CSP.map((d) => edits[d.split(" ")[0]]?.(d) ?? d).join("; ");
const ISOLATED = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };

const wasmCsp = (connect) =>
  withCsp({ "script-src": (d) => `${d} 'wasm-unsafe-eval'`, "connect-src": (d) => (connect ? `${d} ${connect}` : d) });

// [headers, query]; crs=self loads the SRS from this server instead of Aztec's CDN.
const MODES = {
  plain: [{}, ""],
  isolated: [ISOLATED, ""],
  "web-csp": [{ "Content-Security-Policy": withCsp({}) }, ""],
  "web-csp+wasm": [{ "Content-Security-Policy": wasmCsp(`data: ${CRS}`) }, ""],
  "web-csp+wasm+isolated": [{ ...ISOLATED, "Content-Security-Policy": wasmCsp(`data: ${CRS}`) }, ""],
  "web-csp+wasm-no-data+self-crs": [{ "Content-Security-Policy": wasmCsp("") }, "crs=self"],
  "web-csp+wasm+data+self-crs": [{ "Content-Security-Policy": wasmCsp("data:") }, "crs=self"],
  "web-csp+wasm+data+self-crs+isolated": [{ ...ISOLATED, "Content-Security-Policy": wasmCsp("data:") }, "crs=self"],
};

// The SRS prefix bb.js needs (2^17 compressed points) and G2, from bb's own download cache.
const BB_CRS = join(process.env.HOME, ".bb-crs");
const SELF_CRS = {
  "crs/g1_compressed.dat": () => readFileSync(join(BB_CRS, "bn254_g1_compressed.dat")).subarray(0, 2 ** 17 * 32),
  "crs/g2.dat": () => readFileSync(join(BB_CRS, "bn254_g2.dat")),
};

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm", ".json": "application/json" };

function serve(headers) {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^\/+/, "") || "index.html";
    const file = join(DIST, path);
    if (!file.startsWith(DIST)) return res.writeHead(403).end();
    try {
      const body = SELF_CRS[path]?.() ?? readFileSync(file);
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", ...headers });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

/** Resident memory of the browser and all its children, in MB. */
function treeRssMB(rootPid) {
  const ps = execFileSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" });
  const rows = ps.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const pids = new Set([rootPid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (pids.has(ppid) && !pids.has(pid)) (pids.add(pid), (grew = true));
  }
  return Math.round(rows.filter(([pid]) => pids.has(pid)).reduce((s, [, , rss]) => s + rss, 0) / 1024);
}

const tmp = mkdtempSync(join(tmpdir(), "zk-browser-e2e-"));
const only = process.argv.slice(2);
const summary = {};
try {
  for (const [mode, [headers, query]] of Object.entries(MODES)) {
    if (only.length && !only.includes(mode)) continue;
    const server = await serve(headers);
    const url = `http://127.0.0.1:${server.address().port}/index.html?debug&${query}`;
    const bs = await chromium.launchServer({ headless: true });
    const pid = bs.process().pid;
    const browser = await chromium.connect(bs.wsEndpoint());
    const page = await browser.newPage();
    const console_ = [];
    const hosts = new Set();
    let bbMemMiB = 0;
    page.on("console", (m) => {
      if (m.type() === "error") console_.push(m.text());
      const mem = /mem: ([\d.]+) ?MiB/.exec(m.text());
      if (mem) bbMemMiB = Math.max(bbMemMiB, Number(mem[1]));
    });
    page.on("pageerror", (e) => console_.push(String(e)));
    page.on("request", (r) => hosts.add(new URL(r.url()).protocol === "data:" ? "data:" : new URL(r.url()).host));
    let peak = 0;
    const timer = setInterval(() => pid && (peak = Math.max(peak, treeRssMB(pid))), 200);
    const t = Date.now();
    await page.goto(url);
    const r = await page
      .waitForFunction(() => window.__zk, null, { timeout: 180_000 })
      .then((h) => h.jsonValue())
      .catch((e) => ({ ok: false, error: String(e) }));
    clearInterval(timer);
    const out = { ...r, pageMs: Date.now() - t, peakBrowserRssMB: peak, bbWasmMemMiB: bbMemMiB, requestHosts: [...hosts] };
    if (r.ok) {
      const p = join(tmp, `${mode}.proof`);
      writeFileSync(p, Buffer.from(r.proofHex, "hex"));
      writeFileSync(`${p}.pi`, Buffer.from(r.publicInputsHex, "hex"));
      const v = spawnSync(BB, ["verify", "-t", "evm", "-k", VK, "-p", p, "-i", `${p}.pi`], { encoding: "utf8" });
      out.bbVerify = v.status === 0 ? "Proof verified successfully" : `failed: ${v.stdout}${v.stderr}`;
      if (process.env.KEEP_PROOF) writeFileSync(join(process.env.KEEP_PROOF, `${mode}.proof`), Buffer.from(r.proofHex, "hex"));
      delete out.proofHex;
    }
    if (console_.length) out.consoleErrors = console_.slice(0, 5).map((s) => s.slice(0, 300));
    summary[mode] = out;
    console.log(mode, JSON.stringify(out, null, 1));
    await browser.close();
    await bs.close();
    server.close();
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const assets = (f) => statSync(join(DIST, "assets", f)).size;
console.log("dist/assets bytes", Object.fromEntries(execFileSync("ls", [join(DIST, "assets")], { encoding: "utf8" }).trim().split("\n").map((f) => [f, assets(f)])));
// The production CSP must fail (no 'wasm-unsafe-eval'), and so must one without data: for bb's inlined Wasm.
const mustFail = ["web-csp", "web-csp+wasm-no-data+self-crs"];
for (const m of mustFail) if (summary[m]?.ok) (console.error(`${m} unexpectedly passed`), process.exit(1));
const failed = Object.entries(summary).filter(([m, r]) => !mustFail.includes(m) && (!r.ok || !r.bbVerify?.startsWith("Proof verified")));
if (failed.length) {
  console.error("failed modes:", failed.map(([m]) => m).join(", "));
  process.exit(1);
}
