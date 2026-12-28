# Spike: anonymous-claim proofs in the browser

**Verdict: GO.** The note, the Merkle witness and the UltraHonk ZK proof can be produced in a web page with `@aztec-foundation/bb.js` 6.1.0 and `@noir-lang/noir_js` 1.0.0. A proof made in headless Chromium verifies with `bb verify -t evm` against `zk/anon_claim_contract/fixtures/vk` and claims through the claimer's own `claim_anon` path in the Soroban test Env. The claimer Wasm is unchanged (`a9c53143…`, the reviewed hash on testnet).

The web app cannot do it as deployed: its production CSP blocks WebAssembly. It needs `'wasm-unsafe-eval'` in `script-src` and `data:` in `connect-src`, nothing else, if the SRS is served from the same origin.

## Versions

| Piece | Version | Why |
|---|---|---|
| nargo | 1.0.0 (275d3ab) | the pinned compiler; `target/anon_claim.json` is its output |
| `@noir-lang/noir_js` | 1.0.0 (pulls `acvm_js`, `noirc_abi`, `types` 1.0.0) | same release as nargo |
| bb CLI | 6.1.0 | the pair `ultrahonk_soroban_verifier` 0.2.0-beta.1 is tested with |
| `@aztec-foundation/bb.js` | 6.1.0 | same release as the CLI. bb.js moved scope: `@aztec/bb.js` stops at 5.3.0 and has no 6.x |
| `@stellar/stellar-sdk` | 17.5.0 | address XDR for `address_field`; same pin as `scripts/` and `web/` |
| Vite / Playwright | 7.3.8 / 1.66.1 (Chromium 161.0.8219.4 headless) | page build and headless run |

Everything lives in `zk/browser/`, its own package with its own lockfile, so the 173 MB bb.js npm package (native binaries for Node) never enters the `scripts/` or `web/` installs.

## The options that match `bb prove -t evm`

bb.js 6.1.0 has a `verifierTarget` option. `'evm'` maps to `{ oracleHashType: 'keccak', disableZk: false, ipaAccumulation: false }`, the same settings as the CLI's `-t evm` (UltraKeccakZKFlavor). The legacy `{ keccakZK: true }` is equivalent and deprecated.

```ts
import { Barretenberg, UltraHonkBackend } from "@aztec-foundation/bb.js";
import { Noir } from "@noir-lang/noir_js";

const api = await Barretenberg.new({ threads, srsSize: 2 ** 17 });
const backend = new UltraHonkBackend(circuit.bytecode, api);
const { witness } = await new Noir(circuit).execute(inputs);          // gzipped witness
const { proof, publicInputs } = await backend.generateProof(witness, { verifierTarget: "evm" });
const vk = await backend.getVerificationKey({ verifierTarget: "evm" });
```

- `proof` is a flat `Uint8Array` of 7,616 B (238 fields), the exact bytes of the CLI's `proof` file and of `claim_anon`'s `proof` argument. Public inputs are not inside it.
- `publicInputs` is 6 hex strings; concatenated as 32-byte big-endian values they are the CLI's `public_inputs` file (192 B) and `claim_anon`'s `public_inputs` argument.
- `getVerificationKey` returns 1,888 B, byte for byte `fixtures/vk`.
- In a browser, `acvm_js` and `noirc_abi` need their Wasm loaded first: `initACVM({ module_or_path: fetch(acvmUrl) })` and `initNoirC({ module_or_path: fetch(noircUrl) })` with Vite `?url` imports of `@noir-lang/acvm_js/web/acvm_js_bg.wasm` and `@noir-lang/noirc_abi/web/noirc_abi_wasm_bg.wasm`. Node needs no init.
- In Node, bb.js uses its native `bb` binary unless told otherwise. The tests pass `backend: BackendType.Wasm` so they run the Wasm the browser runs.
- `srsSize` is rounded up to 2^17-point chunks; one chunk covers the 4,758-gate circuit (8,192 dyadic). The default 2^19 downloads four times as much for nothing.

The reusable module is [`zk/browser/src/zk-browser-proof.ts`](../zk/browser/src/zk-browser-proof.ts): `Prover.create(circuit, { threads, wasm, srs })`, `prover.prove(inputs)`, `prover.verify(p)`, `prover.verificationKey()`, and the hashing below. It imports only bb.js, noir_js and stellar-sdk and runs unchanged under Bun, Node and Vite.

## Hashing in JS

bb.js's own `api.poseidon2Hash({ inputs })` matches noir-lang/poseidon v0.4.0 `Poseidon2::hash(xs, xs.len())` and `soroban_poseidon::poseidon2_hash::<4, Bn254Fr>`. No helper circuit is needed. The module builds on it:

| Function | Claimer equivalent |
|---|---|
| `Hasher.leaf(nullifier, secret, wasmHash)` | `common::leaf`, Poseidon2 of 4 inputs |
| `Hasher.nullifierHash(nullifier, tripwire)` | `common::nullifier_hash` |
| `Hasher.zeros()`, `Hasher.roots(leaves)` | `zeros`, the frontier update in `commit` / `zkwit roots` |
| `Hasher.path(leaves, index)` | `common::merkle_path` |
| `addressField(strkey)` | `address_field`: sha256 of the ScVal XDR (WebCrypto), top byte cleared |
| `wasmLimbs(hash)` | `wasm_limbs` |
| `witnessInputs(...)` | `common::prover_toml`, the same map noir_js takes |

Evidence, all in `zk/browser/test/node.test.ts` and repeated in the browser page:

- The JS witness for the claimer's sample (5 leaves, note at index 2, recipient and tripwire both C addresses) equals `zk/anon_claim/Prover.toml` field for field, including all 20 siblings and the root.
- The 3 testnet leaves in `proofs/zk.json` give the 3 roots the claimer recorded in its `committed` events, decoded from the stored result meta.
- `addressField` of the testnet recipient (G address) and tripwire (C address) equals public inputs 2 and 3 of the `claim_anon` envelope that landed on testnet, and its root equals input 0.
- `zkwit roots` on those leaves prints the same roots, and `zkwit prover` with a throwaway note writes the same witness as `witnessInputs`, once with a G recipient and C tripwire and once the other way round.

## Acceptance evidence

| Check | Result |
|---|---|
| `bb verify -t evm -k fixtures/vk` on the bb.js proof (Node, Wasm backend) | `Proof verified successfully` |
| Same on the proof from each headless Chromium mode below | `Proof verified successfully` for all 6 that ran |
| One flipped proof byte (100, 3808, 7576), or another recipient in the public inputs | bb verify fails; bb.js `verifyProof` returns false or throws `Deserialized point is not on the curve` |
| Claimer test `bbjs_proofs_from_node_and_chrome_claim_like_the_cli_proof` with `fixtures/bbjs.proof` (Node) and `fixtures/chrome.proof` (Chromium, 1 thread, web CSP plus `'wasm-unsafe-eval'` and `data:`, own SRS) | each pays the bounty, spends the nullifier; three tampered bytes each get 309 first. 25 of 25 claimer tests pass |
| Public inputs from bb.js | byte-identical to `fixtures/public_inputs` |
| Claimer release Wasm built in this branch | sha256 `a9c5314360f1…c5cd`, same as testnet; only `tests/` and two fixture files changed |

ZK proofs are randomized, so a browser proof is never byte-equal to the CLI one; the test asserts it differs.

## Timings and memory

Apple M1, 8 cores, 8 GB. Each browser mode proved 3 times in a row; the first proof includes warm-up. Two runs, the second with a test suite running alongside; ranges cover both.

| Step | Node (Bun 1.4.4 or Node 24, bb.js Wasm) | Headless Chromium, 1 thread | Headless Chromium, 8 threads (COOP+COEP) |
|---|---|---|---|
| bb.js init with SRS cached | 0.3 to 0.5 s | | |
| bb.js init, SRS from Aztec CDN | 12.7 s (2^19 points) | 5.0 to 9.8 s | 2.9 to 5.6 s |
| bb.js init, SRS from the same origin | | 4.9 s | 1.6 s |
| noir_js Wasm init | none | 17 to 84 ms | 15 to 193 ms |
| vk | 0.15 to 0.43 s | 0.25 to 0.48 s | 0.20 to 0.43 s |
| Witness hashing (sample, about 60 Poseidon2 calls) | | 0.27 to 0.62 s | 0.29 to 0.74 s |
| Execute + prove, warm | 0.30 to 0.40 s | 0.39 to 0.47 s (0.67 to 0.71 s under load) | 0.17 to 0.24 s (0.34 to 0.60 s under load) |
| Execute + prove, first in the page | | 0.53 to 0.70 s (1.0 s under load) | 0.29 to 0.52 s (0.60 to 1.0 s under load) |
| Verify (bb.js) | | 0.10 to 0.19 s | 0.06 to 0.13 s |
| bb Wasm linear memory | | 74.6 MiB | 78.6 MiB |
| Process memory | 220 to 418 MB RSS | 371 to 640 MB peak for all Chromium processes | 411 to 545 MB |

For comparison the CLI's `bb prove` takes about 0.1 s. A page load to a verified proof took 5 to 15 s, almost all of it the 18 MB bb Wasm compile and the SRS.

## Sizes

| Asset (Vite build, `zk/browser/dist`) | Bytes | gzip -9 |
|---|---|---|
| bb Wasm, single-thread (base64 of gzipped Wasm in a JS module; only one variant loads) | 5,411,698 | 4,061,374 |
| bb Wasm, multi-thread variant | 5,414,046 | 4,062,097 |
| bb Wasm after decompression in the page | 18,150,008 | |
| `acvm_js_bg.wasm` | 3,050,251 | 845,880 |
| `noirc_abi_wasm_bg.wasm` | 789,608 | 304,021 |
| App chunk (module, stellar-sdk, the spike's copy of `proofs/zk.json`) | 897,171 | 218,251 |
| bb workers | 16,260 | 6,798 |
| SRS: BN254 G1 prefix, 2^17 compressed points, plus G2 | 4,194,304 + 128 | |
| SRS: Grumpkin points (CDN path only; skipped with an own SRS) | 2^15 points | |

About 5.4 MB of code over the wire, plus 4 MiB of SRS. bb.js caches the decompressed SRS in IndexedDB (`idb-keyval`) on the CDN path.

## Headers and CSP

Results per header set (`zk/browser/e2e/headless.mjs`):

| Mode | Result |
|---|---|
| No headers | works, 1 thread (`crossOriginIsolated` false, no SharedArrayBuffer) |
| COOP `same-origin` + COEP `require-corp` | works, 8 threads |
| `web/security-headers.ts` production CSP as is | **fails**: `WebAssembly.instantiateStreaming()` violates `script-src 'self' 'unsafe-inline'` |
| Web CSP + `'wasm-unsafe-eval'` + `connect-src data: https://crs.aztec-cdn.foundation https://crs.aztec-labs.com` | works, 1 thread; with COOP+COEP, 8 threads |
| Web CSP + `'wasm-unsafe-eval'`, own SRS, no `data:` | **fails**: bb.js fetches its inlined Wasm from a `data:application/gzip` URL |
| Web CSP + `'wasm-unsafe-eval'` + `connect-src data:`, own SRS | works with no third-party request at all; with COOP+COEP, 8 threads |

So the smallest change to `web/security-headers.ts` is `'wasm-unsafe-eval'` in `script-src` and `data:` in `connect-src`, plus the two CRS hosts unless the site serves the SRS itself. `worker-src` and `blob:` are not needed: Vite emits bb.js's module workers as same-origin files, which fall back to `script-src 'self'`.

Multithreading needs cross-origin isolation, and single-thread is fast enough for this circuit (under 0.5 s warm). COEP `require-corp` would block cross-origin images without CORP, such as the wallet icons from `stellar.creit.tech`, and COOP `same-origin` cuts `window.opener` for popup wallets such as Albedo. If threads are wanted, isolate only a proving page or iframe, as the bb.js README suggests. Single-thread needs no extra headers.

An own SRS is worth it beyond the CSP: on the CDN path Aztec's CDN sees every hunter's IP at the moment they prove. Serve the first 4 MiB of bb's `g1_compressed.dat` and `g2.dat` and pin their hashes; `Prover.create(circuit, { srs })` loads them with `srsInitSrs` and skips the download.

## Build notes

- Vite: `optimizeDeps.exclude` for bb.js, `acvm_js` and `noirc_abi`, `build.target: "esnext"`, `worker.format: "es"`. No Node polyfills: noir_js, bb.js and stellar-sdk ran without a `Buffer` global once the spike's own code stopped using it.
- `nargo compile` output (`zk/anon_claim/target/anon_claim.json`) is imported as JSON. A product page should pin the artifact by checking its vk against `fixtures/vk` at build time, as the tests do.

## Reproduce

```sh
cd zk/browser
bun install
bun run compile     # nargo 1.0.0 builds target/anon_claim.json
bun run test        # 8 tests: vk, Prover.toml, bb verify, tampering, own SRS, testnet roots, address fields, zkwit
bun run browser     # Vite build, then 8 header and CSP modes in headless Chromium, each proof through bb verify
bun run fixture     # rewrites fixtures/bbjs.proof
```

`KEEP_PROOF=<dir> bun run browser` keeps each mode's proof; `fixtures/chrome.proof` is the one from `web-csp+wasm+data+self-crs`. The claimer test then runs with `cargo test bbjs_proofs` in `zk/anon_claim_contract` after `stellar contract build` there and in `contracts/`. The zkwit test needs the witness build of `zkwit` (see `test:zk` in the root `package.json`) and skips without it.

## Not confirmed

- Only headless Chromium 161 on macOS was run. Firefox, Safari and mobile, iOS memory limits in particular, are untested; bb.js lowers its default SRS on iOS, and this circuit needs only 2^17 points anyway.
- No transaction was sent with a browser proof. The evidence is `bb verify` and the claimer's own verify path in the Soroban test Env with mainnet limits; the on-chain verifier is the same Wasm.
- Loading the bb Wasm from a file (bb.js `wasmPath`) instead of the inlined `data:` URL would drop `connect-src data:`; not tried.
- Witness hashing makes one worker round trip per Poseidon2 call, a few ms each. A path costs about one hash per leaf, so a tree of thousands of leaves takes seconds; bb.js has a batch API (`poseidon2AbsorbChain`) and a synchronous `BarretenbergSync` that were not tried.
- The web app is unchanged: no proving UI and no CSP change were made.
