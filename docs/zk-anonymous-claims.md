# Anonymous claims with zero knowledge

Status: built, tested, security reviewed and run on testnet against separate throwaway fleets: the scripted rehearsal, then a hunter run with the hardened CLI on a fresh armed fleet. The backend indexes the claimer and serves it at `GET /v1/zk`, the website shows it at `/zk`, and `bun run verify` checks it. The main fleet, the rehearsal fleet, their proofs and the tripwire code are untouched. The verifier's ZK path is unaudited beta code.

The claimer on testnet runs Wasm `a9c53143…` (49,633 B), the same bytes the repo builds after the [security review](#security-review); `bun run verify` checks the hash.

## Contents

- [The problem](#the-problem)
- [Design](#design)
- [Tests](#tests)
- [Testnet run](#testnet-run)
- [Backend, website and CLI](#backend-website-and-cli)
- [Security review](#security-review)
- [Measured](#measured)
- [Toolchain](#toolchain)
- [Reproduce](#reproduce)
- [Limitations](#limitations)
- [Not feasible: proving the exploit without revealing it](#not-feasible-proving-the-exploit-without-revealing-it)
- [Files](#files)

## The problem

Today a hunter calls `commit(hunter, sha256(hunter, exploit, salt), wasm_hash)` and later `claim`. The tripwire stores `FirstFor(wasm_hash) = hunter`, so the chain records which account found which bug. `claim_to` can pay a different address, but the committing account is still public.

## Design

The tripwire cannot change in place: it has no self-upgrade, and `propose_patch`/`apply_patch` only repoint the pools' CAP-85 tag. So anonymity comes from a separate **claimer** contract that acts as the hunter towards the unchanged tripwire. The claimer never holds funds: the tripwire pays the recipient directly.

### Flow

1. **Note.** Offline, the hunter draws two random field elements, `nullifier` and `secret`, and builds the exploit Wasm without uploading it (hash `h`). The leaf is `Poseidon2(nullifier, secret, h_hi, h_lo)`.
2. **Commit.** The hunter calls `claimer.commit(leaf)` from any account. The claimer appends it to a depth-20 incremental Merkle tree (Poseidon2) and records the new root with the ledger. The leaf reveals nothing.
3. **Announce.** At least one ledger later, a relayer calls `claimer.announce(h)`. The claimer takes the newest root recorded before this ledger and extends it to live as long as the announcement, or refuses with 313 if no such root is alive, before `h` is revealed. It records the ledger at which `h` became public here and calls `tripwire.commit(claimer, commitment_of(claimer, exploit, h), h)`. The exploit address is fixed in advance: the claimer will deploy it with salt `h`. The tripwire's `hunter.require_auth()` passes because the claimer is its direct caller, and `FirstFor(h)` becomes the claimer.
4. **Upload and deploy.** The relayer uploads the Wasm and calls `claimer.deploy_exploit(h)`, so no hunter account appears as the deployer. The exploit is funded if it needs capital (the reference exploit deposits the decoy's reserves).
5. **Prove.** The hunter rebuilds the tree from `committed` events, takes the newest root recorded before the announcement, and proves locally with nargo and bb.
6. **Claim.** A relayer submits `claimer.claim_anon(proof, public_inputs, recipient, h)`. No signature from anyone is needed. After the checks below, the claimer calls `tripwire.claim_to(claimer, exploit, h, recipient)`. In the same transaction the tripwire runs the exploit, checks that the decoy fell and production did not, freezes the fleet as `Frozen(Claimed(claimer))` and pays the bounty to `recipient`.

### Circuit statement

[`zk/anon_claim/src/main.nr`](../zk/anon_claim/src/main.nr). "I know `nullifier`, `secret` and a Merkle path such that `Poseidon2(nullifier, secret, wasm_hi, wasm_lo)` is a leaf under `root`, and `Poseidon2(nullifier, tripwire) = nullifier_hash`."

| Input | Visibility | Meaning |
|---|---|---|
| `root` | public | A root the claimer recorded |
| `nullifier_hash` | public | `Poseidon2(nullifier, tripwire)`, spent once |
| `recipient` | public | Payout address, `sha256(xdr(address))` with the top byte cleared (248 bits) |
| `tripwire` | public | The tripwire's address, same encoding; scopes the nullifier and the proof to one fleet |
| `wasm_hi`, `wasm_lo` | public | The exploit's Wasm hash as two 128-bit limbs |
| `nullifier`, `secret` | private | The note |
| `path_siblings[20]`, `path_bits[20]` | private | Merkle path; each bit is constrained to 0 or 1 |

Range checks keep every public input canonical. All hashes are Poseidon2 on BN254 with t=4 and `message_size` equal to the input length, which is what `soroban_poseidon::poseidon2_hash::<4, Bn254Fr>` computes on chain. Leaves hash 4 inputs and nodes hash 2, so a leaf cannot pass as a node.

### What `claim_anon` checks

[`zk/anon_claim_contract/src/lib.rs`](../zk/anon_claim_contract/src/lib.rs), in order. Claimer errors start at 300, so they never collide with tripwire codes (1 to 19), which also surface here.

1. Six 32-byte public inputs; `root` and `nullifier_hash` below the BN254 modulus (301). A non-canonical nullifier hash would be a second storage key for the same note.
2. `root` was recorded (302); `h` was announced (303); the root was recorded strictly before the announcement (304).
3. `recipient`, `tripwire` and the Wasm limbs equal values the claimer computes from the `recipient` argument, its stored tripwire and `h` (305, 306, 307).
4. The nullifier hash is unspent (308).
5. `UltraHonkVerifier::new(env, Flavour::Zk, VK).verify(proof, public_inputs)` (309). `VK` is `fixtures/vk` compiled into the Wasm, so the Wasm hash pins the circuit. It is never a deploy argument or taken from the caller. With a deploy-time key, a claimer of the right Wasm could carry the key of a circuit that proves nothing; the test `a_proof_of_another_circuit_is_refused` uses such a circuit (`zk/forged_claim`).
6. Mark the nullifier spent, then call `tripwire.claim_to`. Any tripwire refusal reverts the whole call, nullifier included. The exploit cannot re-enter the claimer or the tripwire, because the host forbids re-entry.

### The three pitfalls

**Anonymity set.** The proof shows membership in a root without revealing the leaf, so the claimer is one of every leaf committed before the announcement. That set is only as large as the number of real commits; a Decoy fleet will see few hunters.

**Front-running.** `recipient` is a public input and the claimer recomputes it. Changing the argument fails with 305. Rewriting the public inputs to match makes the proof fail with 309. A copier who resubmits the identical transaction pays the same recipient.

**Fee payer linkage.** Every transaction has a public source account. Only `commit` should come from the hunter's account; announce, upload, deploy, funding and claim go through a relayer. `claim_anon`, `announce` and `deploy_exploit` need no signature, so a relayer submits them from its own account and pays the fee. A fee bump alone does not help, because the inner transaction still needs a funded source. The exploit's capital is another linkage vector: it must come from an unlinked source, or the exploit must not need capital. A relayer service with a fee paid out of the bounty (a Tornado-style `relayer, fee` public input pair) is not built.

### Keeping "first discoverer wins"

- The leaf commits to `h`, so a note made before `h` was known cannot claim with someone else's exploit (307).
- Only roots recorded strictly before the announcement can claim (304). A copier learns `h` from the announcement or the upload, so any note they commit lands in a later root.
- At announce time the claimer becomes `FirstFor(h)` on the tripwire. A copier who then commits `h` directly on the tripwire and claims gets the tripwire's #18.
- If someone committed `h` directly on the tripwire **before** the announcement, the tripwire keeps them as `FirstFor`. `claim_anon` then reverts with #18 and the nullifier stays unspent, and that hunter can claim directly. This only happens if they knew `h` first, which means the hunter leaked it or the other hunter built the same Wasm. Both cases are tested.

The hunter must announce before uploading. The announcement, the root it keeps alive and the tripwire commit all expire a day after the announcement (`COMMIT_TTL`). A root used to expire a day after its own commit, so a hunter whose last commit was hours old at the announcement could be left with no provable root while the hash was already public.

### Payout address

The bounty can go to a G address that has never transacted, as long as the bounty is native XLM. The XLM SAC creates the account when the amount is at least two base reserves (protocol 30 host, `stellar_asset_contract/balance.rs`). The testnet run did exactly that. A credit-asset bounty to a fresh G address fails with SAC error 13 (`TrustlineMissingError`); use a C or W smart account instead. `claim_anon` takes an `Address`, so it cannot pay a muxed M address the way the tripwire's own `claim_to` can.

## Tests

| Suite | Count | Command |
|---|---|---|
| Circuit | 12 passing | `nargo test` in `zk/anon_claim` |
| Claimer with the real tripwire, pool_v1, pool_frozen and Registry fixture builds from `contracts/target` | 24 passing | `cargo test --locked` in `zk/anon_claim_contract` |
| Existing contracts, unchanged | 49 passing | `cargo test --locked` in `contracts/` |
| Keyless on-chain checks, including both ZK fleets | 131 passing | `bun run verify` |
| Hunter tooling: relayer auth guard, leaf checks against real testnet roots and a lying API, a local proof whose argv and `ps` never show the note | 28 passing | `bun run test` in `scripts/` |
| Backend ZK indexer, decoder (real testnet events), API including `/v1/zk/leaves` on Fastify and Workers | 81 of the backend's 474 (`test/zk.test.ts`, and the ZK tests in `test/fetch-router.test.ts`) | `bun test` in `backend/` |
| Backend relayer: the recorded testnet claim and funding transactions, auth guards, configured claimer only, upload before announce, faucet once per exploit, daily cap, RPC budget, Fastify and Workers parity | 94 of the backend's 474 (`test/zk-relay.test.ts`, `test/relay-routes.test.ts`) | `bun test` in `backend/` |
| Website ZK data, nullifier validation, fallback | 21 of the web's 39 | `bun run test` in `web/` |
| All of the above except `verify` | | `bun run test` from the repo root (skips the circuit tests if nargo is missing) |

The claimer tests cover:

- **Happy path:** the bounty reaches the recipient, the tripwire ends empty, the claimer holds nothing, the status is `Frozen(Claimed(claimer), ledger)`, every pool reports version 99, the decoy is drained, production pools are untouched and the nullifier is spent.
- **Refusals:**
  - a replayed nullifier (308)
  - a second claim after the freeze (#1)
  - a wrong recipient argument (305), or public inputs rewritten for another recipient (309)
  - tampered, truncated and non-ZK proofs (309)
  - a proof for another exploit (307) or another tripwire (306)
  - an unknown root (302), or a root from the announcement ledger (304)
  - no announcement (303)
  - a claim in the announcement ledger (#14)
  - malformed inputs (300, 301) and non-canonical leaves (311)
  - a proof of another circuit with the same public inputs (309), and a deploy that tries to pass a key
  - an announcement with no live root before it, including on an empty tree (313)
- **Lifetimes:** an announcement 20 hours after the last commit can still claim a day later, also when someone commits in the announcement ledger.
- **Copiers:** one who committed first directly on the tripwire wins (#18 for the claimer, nullifier not spent); one who commits after the announcement loses (#18 for the copier).

Every claim in the tests runs with no auth mocked, so neither hunter nor relayer signs anything. `zk/forged_claim/prove.sh` rebuilds the forged-circuit fixtures.

## Testnet run

`bun run zk:rehearsal` on 2026-12-28, recorded in [`proofs/zk.json`](../proofs/zk.json). Roles: `admin` deployed and seeded the fleet, committed the two other leaves and funded the exploit; `hunter` committed the note; `relayer` uploaded and deployed the claimer, announced, deployed the exploit and paid the claim fee.

| Contract | ID |
|---|---|
| Tripwire (release Wasm `967c0114…`) | `CDJAZSFATL3YGUR6U7ETOZGLLLHULL5MZ75U3MPEYRHVLAR5MDV33R66` |
| Decoy pool (pool_v1) | `CAV2SXLXOGVEKH5E6LS3OGAUKA4472W3NRSSSAQUQ6FNBSI3X76PBQJ4` |
| Production pools | `CDUIVB7IYCSZ4LXBGSGEYUR4L22ZN7HZDDWRT7SBKSCPEDH3ZAHYXWH3`, `CA732XHR2WSXAAQTOXDU2BDW7IAJHEVGLV3D5STK7O4WGNLMVNP3XFYD` |
| Claimer (Wasm `a9c53143…`) | `CDZOQRGYXV3SSWECB3R4CHZNEQQ6DAXFTM2Y2ZFLIR3WTG2W3LQ476ZF` |
| Exploit, deployed by the claimer | `CD5UBRSDBZJQV2LUH22NLGXIPCASCPVTIU6PUYTDXHTPELYISVCEEFZS` |
| Recipient (new account) | `GDCM2M6Z3HGC7BO4BNDKGZXXFILQ7EXBFKJMUZ63FNFYOZC7NXMUXF5I` |

| Step | Transaction |
|---|---|
| Deploy tripwire | `528bb781b6c62fec42c423c1242847331c403accf737a9bc65cd7d436b8f695b` |
| Deploy fleet | `5da84b679af34f8536667b4057b8861cf5d4a147fb7455760591247f43ddf2e9` |
| Fund bounty (100 XLM) | `771e73dd57b70f5bae0689fa1860611587ea3531eba75821e3766967300a8667` |
| Upload claimer Wasm | `1d0425530e10a0abf56d25bbba7ae93a03b4904378a08f4fbd15e82a04259c53` |
| Deploy claimer | `7c122cc9db9803689cc70ab118d75d13d80c18c77de1204371f397ce9956af0d` |
| Hunter commits the note (leaf 1 of 3) | `754776f4f3a9b8bc3920a48ee5004642f537988528d4c4a978ea3dc12864e3b3` |
| Relayer announces; claimer commits to the tripwire | `8141f12b6af83f07c6d29545520a17d549ec6a60a0acd5a3498eff7e8d79b0c0` |
| Claimer deploys the exploit | `0b170ea907840abe92e9d71098250101fadb675ffeed95215a1dc8bef7636cce` |
| `claim_anon` by the relayer | `e5dcae4a3542efd81cb72bd2a08df8701085a268a0703b5d4c241a8548229a78` |

Seeding, pokes, other leaves and exploit funding are also in `proofs/zk.json` (19 transactions). After the claim: `getTransaction` SUCCESS, the tripwire status is `["Frozen",["Claimed","CDZOQRGY…"],6482347]`, versions `[99,99,99]`, the recipient holds 100 XLM, and nullifier hash `24ed8970…` is spent. The same `claim_anon` simulated again on testnet is refused with `Error(Contract, #308)`.

An earlier fleet (claimer `CDBI25IT…`, claim `b82d2e03…`) and a second one claimed with `bun run zk:claim claim <recipient> --send` (claimer `CBFJQ6OL…`, claim `466d2a32…`) ran the claimer from before the security review. Both claims succeeded; they are left on chain but no longer recorded, because that code had the key-substitution bug below.

**What this run does not show.** One operator played every role and the evidence file names the hunter's leaf, so it shows the mechanics, not anonymity. The anonymity set is three leaves, two of them filler. The exploit Wasm was already on chain from the rehearsal fleet, so "announce before upload" was not exercised in this run; the hunter run below does, and the copier cases are covered by the local tests.

### Hunter run with the hardened tools

On 2026-12-28 the fleet in `proofs/zk.json` was already frozen, so `bun run zk:hunter-fleet` deployed a fresh armed fleet with the reviewed claimer (`a9c53143…`) and two filler leaves, and the hunter steps then ran one by one through `bun run zk:hunter`, which is `zk:claim` on that fleet. Everything is in [`proofs/zk-hunter.json`](../proofs/zk-hunter.json) (20 transactions); `proofs/zk.json` is unchanged. The exploit is the reference exploit with a 16-byte random custom section appended, so its Wasm hash (`0beafccc…`, 3,067 B) had never been on chain before the announcement. The zk admin funded it with `bun run zk:hunter-fund`, standing in for capital not linked to the hunter.

| Contract | ID |
|---|---|
| Tripwire (release Wasm `967c0114…`) | `CBSMK7JGSG5NMN4RNWOZ2OTXECPPCO6VCQYOMLVOQUHIARP7GW3F2M6A` |
| Decoy pool (pool_v1) | `CATBP7USLCRBV4ALPRDJXI2MCJUORCYLVALAX457Q4B3MQLCVEQ5E2GI` |
| Production pools | `CDUE4DEAVL5CNDY2YGUA7I2PDSVHKCSA72LUN5WJRFUDREX5IYFIAKK2`, `CCSSD6Q6AN3IN7YDYMVJ44UXJV2QEYWB5AEI6ZBXBKAXYI36AAUVHABE` |
| Claimer (Wasm `a9c53143…`) | `CB7YZQEIYNJHKBQUZUK6SBFHW3EDLSBTAEW75G3TECTWBLL7STAJZSC6` |
| Exploit, deployed by the claimer | `CAZNXWZ5LADFLWEPU6CX6IPALIE6VTBIIHXW5EPWLUZ3QO4O2E6GRVK3` |
| Recipient (new account) | `GAC4LSITEJ4CSKXS3SR3ROCLRU2IG4IWKJP3XY7XBKAFLQA6SEIY2FCG` |

| Step | Command | Transaction |
|---|---|---|
| Deploy claimer | `zk:hunter-fleet` | `31c3422170ac337cbb869158914e479c54774974860c51a414d3d57e937aa3f3` |
| Hunter commits the note (leaf 2 of 3) | `zk:hunter commit` | `12465b194f44b305cf7c90ea2e76de1bfdb7a9a72fc1dab2f14c12558adbd3ad` |
| Relayer announces, before the upload | `zk:hunter announce` | `609b3e8fd48aa9c20b62187fad21b5c633bacac2a24dc6beabab452eea660bf5` |
| Relayer uploads the exploit | `zk:hunter upload <wasm>` | `37fedbffc3ae56ceb510ffabe2720a8af67b137f332686683ab6996ff7906cd3` |
| Claimer deploys the exploit | `zk:hunter deploy` | `1e23b7a23ea8c56b39cec798ac25e97a2ffc368849d070e0dbd316c816e980d5` |
| Fund the exploit (ZKA, ZKB) | `zk:hunter-fund <exploit>` | `7190246aa443b709ab63befa2138d139680b29c41229a019019a11ecf77c8036`, `c2f50fa1c3b73d0b12952e2e998dbd5bf87ed7514fef14b00c640d28525b7b9e` |
| `claim_anon` by the relayer | `zk:hunter claim <recipient> --send` | `5dc6c46c88b58569814784c6f68e1d7150a2f864659bfa0e66b880648a5640f9` |

Every relayed call passed the auth guard (no auth entries). After the claim: `getTransaction` SUCCESS at ledger 6483670, status `["Frozen",["Claimed","CB7YZQEI…"],6483670]`, versions `[99,99,99]`, the recipient holds 100 XLM and did not exist before, nullifier hash `03e7d5d8…` is spent, the claimer holds nothing, and the same claim simulated again is refused with `Error(Contract, #308)`. The whole run cost 0.73 XLM in fees, 0.48 of it the exploit upload. Before sending, the claim was also proved with `DECOY_API` pointing at a stand-in for `/v1/zk/leaves` on this claimer: honest leaves were accepted after the root check, a swapped leaf was refused and RPC used instead, and with RPC ruled out the swapped leaf failed the claim with both reasons. `bun run verify` checks the run, including the order commit, announce, upload, deploy, claim and that only the commit came from an account other than the relayer.

The second filler commit was dropped from the RPC queue the first time; the deployment transactions were read back from chain into `proofs/zk-hunter.json` and the filler sent again (`5b2b0159…`). `submit` now sends a dropped transaction again on its own once its time bound has passed.

## Backend, website and CLI

- **API.** The backend indexes the claimer's `committed`, `announced` and `anon_claimed` events into the existing event table under the key `zk:<claimer>`, with its own cursor, so the main fleet's `/v1/events`, alerts and keeper never see them (a test checks the main responses stay byte-identical). `GET /v1/zk` returns the ZK fleet's status and versions, the note tree size and latest root, the indexed events and the claims with their spent flag, and the measured limits. `GET /v1/zk/nullifier/<64 hex>` answers whether a note was spent, validated before any RPC call and rate limited. `GET /v1/zk/leaves?from=&limit=` returns the indexed leaves in index order for hunters whose claimer is older than RPC retention. Both run on Fastify and on Cloudflare Workers. Set `ZK_CLAIMER_ID` and `ZK_TRIPWIRE_ID` to turn it on ([backend/README.md](../backend/README.md)).
- **Website.** `/zk` shows the live state from `/v1/zk`, the event timeline and claims, a nullifier checker, the hunter steps with copyable commands, the measured costs and these limits. If the API is unreachable it renders the recorded run from `proofs/zk.json` and says so. The home page links to it and `/proofs` lists the ZK transactions. Proving stays in the CLI.
- **Relayer API.** With `ZK_RELAYER_SECRET` set, `POST /v1/zk/relay/{announce,upload,deploy,claim}` send those steps from the API's relayer key, so a hunter in the browser signs only the `commit`. They call only `ZK_CLAIMER_ID`, simulate first, refuse any simulation that asks for a signature beyond the relayer's envelope (the same guard as `zk:claim`), and are capped per IP, per day and per fee. `POST /v1/zk/relay/fund` (with `ZK_FAUCET_SECRET`) is a testnet faucet for the reference exploit's capital, see the limitation below. A tx still in flight answers `PENDING`; `GET /v1/zk/tx/<hash>` reports it. Details and error codes: [backend/README.md](../backend/README.md#zk-relayer).
- **CLI.** `stellar decoy zk [--nullifier <hex>]` reads the claimer, the ZK fleet's status, the note count and root, and whether a nullifier is spent. It signs nothing.

## Measured

Local and testnet figures are both for the reviewed claimer `a9c53143…`.

| What | Local test Env (release Wasm, mainnet limits enforced) | Testnet |
|---|---|---|
| `claim_anon` CPU (verify, exploit run, freeze, payout) | 112,212,879 instructions | 117,838,752 instructions (simulation), 29.5 percent of the 400M limit |
| `claim_anon` ledger entries | 30 read, 13 written | 16 read-only, 13 read-write footprint (limit 400) |
| `claim_anon` write bytes | 2,904 B | 2,776 B (limit 132,096) |
| `claim_anon` memory | 9.3 MB (limit 40 MiB) | |
| `claim_anon` envelope | | 10,328 B with the 7,616 B proof (limit 132,096) |
| `claim_anon` fee | | 0.0111 XLM charged |
| `commit` | 23,060,145 instructions | 24,120,049 instructions, 0.0024 XLM |
| `announce` (includes the tripwire commit) | 2,308,702 instructions | 2,645,168 instructions, 0.0018 XLM |
| `deploy_exploit` | | 1,412,896 instructions, 0.0019 XLM |
| Claimer Wasm upload, 49,633 B | | 0.0123 XLM charged, 0 B written: the code was already on chain from an interrupted run |
| Exploit Wasm upload, 3,067 B, first time on chain | | 0.4807 XLM charged (hunter run) |
| Deploy claimer | | 0.0266 XLM |
| Proving | about 0.1 s for `bb prove` on an Apple M1 | 4.1 s from reading events to a locally verified proof, including `cargo run`, nargo and bb |

Verification dominates. The earlier standalone prototype measured 105.2M instructions for verify plus one token transfer, so the exploit run, health checks, freeze and payout add about 7M. Every deploy, upload and claim in the script is simulated first and its cost logged and stored in `proofs/zk.json` (`costs`). The testnet rent spike is over: the first upload of the earlier 47,880 B claimer cost 3.88 XLM, against about 3,171 XLM for an 8.5 KB upload on 2026-12-22.

## Toolchain

| Tool | Version | Installed with |
|---|---|---|
| nargo | 1.0.0 (275d3ab) | `noirup -v 1.0.0` |
| bb | 6.1.0 | official `bbup` installer, then `bbup -v 6.1.0` |
| noir-lang/poseidon | v0.4.0 (e105cdd) | `Nargo.toml` git dependency |
| ultrahonk_soroban_verifier | 0.2.0-beta.1 | crates.io |
| soroban-poseidon / soroban-sdk | 30.0.0 / 30.0.0 | crates.io |
| rustc | 1.100.1 | `zk/rust-toolchain.toml`, same pin as `contracts/` |
| stellar-cli | 30.1.0 | `stellar contract build` |
| Bun / stellar-sdk | 1.4.4 / 17.5.0 | scripts |

`prove.sh` and the scripts refuse any nargo or bb other than 1.0.0 and 6.1.0, the pair the verifier repository tests.

## Reproduce

```sh
# local
(cd contracts && stellar contract build)            # the claimer tests load these builds
(cd zk/anon_claim && ./prove.sh)                    # witness, nargo test, bb prove and verify, fixtures
(cd zk/anon_claim_contract && stellar contract build && cargo test -- --nocapture)

# testnet: a new throwaway fleet, writes only proofs/zk.json, keys in .decoy-zk-keys.json
bun run zk:rehearsal
bun run verify

# testnet: an armed fleet for the hunter CLI, writes only proofs/zk-hunter.json (refuses to overwrite it)
bun run zk:hunter-fleet
```

A hunter with their own exploit:

```sh
bun run zk:claim note path/to/exploit.wasm   # private note in .decoy-zk-note.json (mode 0600)
bun run zk:claim commit                      # the only step from the hunter's account
bun run zk:claim announce                    # relayer, before the Wasm is uploaded
bun run zk:claim upload path/to/exploit.wasm # relayer, refused before the announcement
bun run zk:claim deploy                      # relayer; then fund the exploit if it needs capital
bun run zk:claim claim <recipient>           # proves and simulates; add --send to submit
```

**Why outside `contracts/`.** `scripts/src/release.ts` packs every tracked file under `contracts/` into the SEP-58 source archive. The claimer is its own Cargo workspace under `zk/` with its own lockfile, and `contracts/` is unchanged: same Wasm hashes and 49 passing tests.

## Security review

An internal review on 2026-12-28 tried to prove each candidate issue with a failing test before reporting it. It is not a third-party audit.

| ID | Severity | Finding | Fix |
|---|---|---|---|
| F1 | High | The verification key was a constructor argument, so the claimer's Wasm hash did not pin the circuit. Reproduced: the same Wasm deployed with the key of a circuit that proves nothing (`zk/forged_claim`) paid a forged claim with no note. A hunter who used such an instance would lose the bounty, and the tripwire would then treat that claimer as first committer. | The key is compiled in from `fixtures/vk`; the constructor takes only the tripwire. Tests `a_proof_of_another_circuit_is_refused`, `the_key_cannot_be_chosen_at_deploy` |
| F2 | Medium | A root expired a day after its own commit, not after the announcement. Reproduced: a commit 20 hours before the announcement could not claim 5 hours after it (302). `announce` also succeeded with no live root. | `announce` keeps the newest root before its ledger alive as long as the announcement, or refuses with 313 before revealing the hash. Three regression tests |
| L2 | Low | The relayer signed whatever simulation asked for. `announce`, `deploy_exploit` and `claim_anon` need no auth, but the exploit's constructor or `run` could `require_auth` a hardcoded relayer address, and a source-account entry is authorized by the relayer's envelope signature alone, for example to move the relayer's tokens. | Fixed: before signing a relayed claimer call, `zk:claim` and `zk:rehearsal` refuse any auth entry except the claimer's own address credentials, so source-account credentials, the relayer's address and any other address are rejected and nothing is sent ([`scripts/src/lib/auth-guard.ts`](../scripts/src/lib/auth-guard.ts)). Tests in `scripts/test/auth-guard.test.ts` include a crafted entry for the relayer |
| L4 | Low | Leaves lived only in events. The contract keeps the frontier, not the leaves, and public RPC keeps about 7 days of events, so `fetchLeaves` could not rebuild the tree of an older claimer. | Fixed: the backend serves its indexed `committed` rows at `GET /v1/zk/leaves`; `zk:claim` uses it when `DECOY_API` is set or RPC no longer retains the claimer's deploy ledger, recomputes every root with the contract's Poseidon2 and accepts the list only if each stored root matches, the count equals `next_index` and the last root equals `latest_root`. A wrong API is refused, never trusted. Tests in `scripts/test/leaves.test.ts` and `backend/test/zk.test.ts` |
| I3 | Info | The note's nullifier and secret reached `zkwit` as arguments, visible to other local users in `ps`, and stayed on disk in `zk/anon_claim/Claim.toml` and `target/claim.gz` after proving. | Fixed: `zkwit` reads the note on stdin; the prover inputs (mode 0600) and the witness live in a fresh 0700 temp dir that is deleted after proving, with `noir-execute` taking the artifact and inputs by path; only the proof and public inputs are kept in `target/claim`. `scripts/test/secrets.test.ts` proves locally while sampling `ps` from another process and checks argv, the samples and the leftover files |
| L1, L3, L5, L6, I1, I2, I4 | Low, Info | Listed under [Limitations](#limitations) | Documented |

Checked and found sound: proof length, public-input count and canonical encodings are enforced by the verifier; addresses and Wasm hashes are compared as exact bytes on chain, so there is no field aliasing; a nullifier hash is fixed per note; only the claimer can authorize `commit` and `claim_to` as itself; the exploit cannot re-enter; a spent nullifier entry can be restored after archival but never re-created.

The review also hardened the tooling: `zk:claim` refuses to run without the ZK keys and proofs paths (it would otherwise fall back to the main fleet's files), and script transactions now bid a configurable inclusion fee, re-simulate once when a load-balanced RPC returns a stale simulation, and are sent again once if the RPC dropped them and their time bound has passed. L2, L4 and I3 were fixed after the review and exercised in the [hunter run](#hunter-run-with-the-hardened-tools).

## Limitations

- **Beta, unaudited verifier.** `ultrahonk_soroban_verifier` 0.2.0-beta.1 shipped 2026-12-22. The OpenZeppelin audit covers 0.1 only and predates the bb 6.1 port and the ZK flavour this uses. 0.1.0 was yanked for a gap in recursion accumulator handling.
- **The claimer and circuit are unaudited.**
- **Browser proving is a spike, not a feature.** A proof made by `@aztec-foundation/bb.js` 6.1.0 in headless Chromium passes `bb verify` and the claimer test; see [zk-browser-spike.md](zk-browser-spike.md). The website does not prove, and its CSP would need `'wasm-unsafe-eval'` first. Proving here uses the bb CLI.
- **Small anonymity set and timing.** A claim follows an announcement, and the note precedes it.
- **Exploits with constructor arguments are not supported.** `deploy_exploit` deploys with none.
- **One claimer per tripwire, fixed at deploy.** A main-fleet claimer would be a new deployment pointing at that tripwire. It needs no tripwire change, but it does need the owner's decision.
- **Lifetimes.** Announcements, the root each one keeps alive and the tripwire commit expire a day after the announcement; other roots a day after their commit. Nullifiers live in persistent storage with a week of TTL, extended on use. An archived persistent entry can be restored but never re-created, so expiry does not reopen a spent nullifier.
- **A lapsed announcement reopens the race.** If no claim lands within that day, anyone can announce `h` again, and every note committed before the new announcement can claim, including a copier's made after the upload. A lapsed direct commit on the tripwire behaves the same way. If a direct hunter committed `h` first and their `FirstFor` lapses before the claimer's commitment, the claimer stays refused with #18 until its own commitment lapses too.
- **Leaves after RPC retention come from the Decoy API.** It holds them only if its indexer ran within 7 days of the claimer's first commit; a gap is served as a 503, and a hunter with no such API needs another full-history source. Whatever the source, `zk:claim` checks the leaves against the on-chain root (L4 above).
- **Filling the tree.** The tree holds 2^20 leaves and `commit` is permissionless. At the measured 0.0015 XLM per commit, 1,048,576 commits cost about 1,573 XLM, after which `commit` fails with 310 and anonymous claims need a new claimer. Direct claims on the tripwire are unaffected.
- **The exploit has no owner.** The claimer deploys it with no constructor arguments, so funds left in it after the claim, such as its capital or the drained decoy liquidity, can only leave to an address written into its Wasm, which links that address to the claim. The reference exploit's `run` takes no auth, so once deployed and funded anyone can fire it outside a claim; the decoy then sits below its checkpoint and `trip_breach` can freeze the fleet with no bounty. Require the tripwire's auth in `run`, or fund and claim in consecutive ledgers.
- **Guessable Wasm.** A copier who can predict the exact Wasm bytes, such as the public `exploit_demo`, can commit a note for its hash before the announcement and race the claim.
- **Local and network linkage.** `bun run zk:claim` keeps the hunter and relayer keys in one file, `.decoy-zk-keys.json`, which `zk:rehearsal` also uses and whose `hunter` and `relayer` accounts `proofs/zk.json` names. Run directly, `bun src/zk-claim.ts` refuses any keys file but `.decoy-zk-keys.json` and any proofs file but `proofs/zk.json` or `proofs/zk-hunter.json`. Use fresh keys kept apart, and submit the hunter's commit and the relayer's calls from different networks or RPC providers: the RPC operator sees both, and a short gap between commit and announcement narrows the set. The note itself stays in `.decoy-zk-note.json` (mode 0600) until you delete it.
- **The relayer service sees who asks.** The backend relayer pays the fees, so no hunter account appears after the commit, but its operator and host see the IP behind each call, and with it the Wasm hash, the exploit and the recipient. The relay routes stay out of the access log and the Worker has invocation logs off; that is a policy, not a guarantee. Use Tor or a VPN, or run `zk:claim` with your own relayer key. No fee is taken from the bounty (no `relayer, fee` public inputs), so the relayer is a cost the operator carries, bounded by its daily caps.
- **The testnet faucet links the exploit's capital to the operator, not to you.** `POST /v1/zk/relay/fund` sends the decoy's reserves from the ZK fleet's admin to an exploit the claimer deployed for an announced hash, once per exploit and token. On chain the capital visibly comes from the admin. It exists so the reference exploit can run in a demo; a real hunter funds their own exploit from capital not linked to them, or writes one that needs none.
- **The nullifier checker sees who asks.** `/v1/zk/nullifier/<hash>` and the `/zk` checker send the hash, with your IP, to the API and its host. The backend keeps these lookups out of its access log and the Worker has invocation logs off, but the host and the RPC behind it still see the request. A note's nullifier hash is unknown until its claim, so check only hashes that are already public, never your own unspent note.

## Not feasible: proving the exploit without revealing it

This hides who found the bug, not the bug. The exploit still runs in public, because the bounty's guarantee is that the deployed code really broke.

- **Noir.** A circuit would re-implement the pool's semantics, so the proof would cover a model rather than the deployed Wasm. Any gap voids the guarantee.
- **RISC Zero.** No guest runs `soroban-env-host`, and a contract cannot read a ledger state root to check that the guest's input state equals live pool state. The Soroban RISC Zero verifier is unaudited, on SDK 25, with no published deployment.

## Files

| Path | What |
|---|---|
| `zk/anon_claim/src/main.nr` | Circuit and 12 tests |
| `zk/anon_claim/prove.sh` | Pinned-toolchain check, fixture witness, `bb prove` and `bb verify`, a tampered-recipient rejection, a non-ZK proof |
| `zk/anon_claim_contract/src/lib.rs` | The claimer: `commit`, `announce`, `deploy_exploit`, `claim_anon`, views |
| `zk/anon_claim_contract/tests/claim.rs` | 24 end-to-end tests with the real Decoy builds |
| `zk/anon_claim_contract/examples/zkwit.rs` | Leaf, `Prover.toml` and the root after each leaf, with the contract's hashing; the note arrives on stdin |
| `zk/anon_claim_contract/examples/forged_witness.rs` | `Prover.toml` for the forged-circuit fixture |
| `zk/anon_claim_contract/fixtures/` | `vk` (compiled into the claimer), `zk.proof`, `non_zk.proof`, `public_inputs`, `exploit.wasm`, and the forged-circuit `forged.vk`, `forged.proof`, `forged_public_inputs` |
| `zk/forged_claim/` | Test-only circuit with the same public inputs and no statement, and its `prove.sh` |
| `scripts/src/zk-rehearsal.ts` | The testnet flow; writes `proofs/zk.json`, or with `--no-claim` and `--fund` the hunter fleet in `proofs/zk-hunter.json` |
| `scripts/src/zk-claim.ts`, `scripts/src/lib/zk.ts` | Hunter tool and shared ZK helpers: leaves from RPC or the API checked against the chain, local proving |
| `scripts/src/lib/auth-guard.ts` | Refuses relayed claimer calls whose simulation asks for a signature |
| `scripts/test/` | Auth guard, leaf checks, private proving |
| `scripts/src/verify.ts` | Keyless checks of `proofs/zk.json` and `proofs/zk-hunter.json` |
| `proofs/zk.json` | Contract IDs, transactions with XDR, costs |
| `proofs/zk-hunter.json` | The hunter run: fleet, claimer, every transaction with XDR, the claim under `hunterRuns` |
