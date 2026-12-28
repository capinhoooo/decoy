<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy scripts

**Deploy the fleet, run the whole claim and patch story on testnet, verify it with no key, keep it alive, and hunt it from the Stellar CLI.**

Bun scripts on `@stellar/stellar-sdk` 17.5.0 and the Stellar CLI 30. Every transaction they send is appended to [`proofs/testnet.json`](../proofs/testnet.json) with its envelope, result and meta XDR.

![runtime](https://img.shields.io/badge/runtime-Bun%201.4.4-0B2A3D)
![cli](https://img.shields.io/badge/Stellar%20CLI-30.1.0-1E7EA0)
![verify](https://img.shields.io/badge/verify-all%20checks%20passing-4DB6D6)

[Root README](../README.md)

</div>

## Contents

- [Commands](#commands)
- [verify](#verify)
- [build:release](#buildrelease)
- [reproduce](#reproduce)
- [The stellar decoy plugin](#the-stellar-decoy-plugin)
- [Standalone keeper](#standalone-keeper)
- [Redeploying](#redeploying)

## Commands

Run from the repo root.

| Command | What | Source |
|---|---|---|
| `bun run verify` | Checks every on-chain claim with public RPC, then Horizon, then the stored XDR. No key | [`src/verify.ts`](src/verify.ts) |
| `bun run build:release` | SEP-58 release build of the four deployed contracts in the pinned stellar-cli image; `deploy` refuses anything else | [`src/release.ts`](src/release.ts) |
| `bun run reproduce` | Rebuilds the deployed contracts from the SEP-58 source archive in the same image and compares each hash with `proofs/testnet.json`. No key; needs Docker | [`src/reproduce.ts`](src/reproduce.ts) |
| `bun run keeper` | Watches the fleet and calls `trip_breach` or `poke`; permissionless | [`src/keeper.ts`](src/keeper.ts) |
| `bun run keepalive` | One `bump` of the tag, code and every pool, then a 30-day TTL extension of the owner account, its policy, its verifiers and their code (none of which the tripwire's `bump` reaches) | [`src/keepalive.ts`](src/keepalive.ts) |
| `bun run deploy` | Uploads the Wasm, deploys the tripwire and the fleet, funds the bounty, seeds and pokes the pools | [`src/deploy.ts`](src/deploy.ts) |
| `bun run demo` | Builds, deploys, then plays the story: greedy exploit refused, front-runner refused, claim pays and freezes, LP withdraws, early and unpublished patches refused, then patch | [`src/demo.ts`](src/demo.ts), [`src/patch.ts`](src/patch.ts) |
| `bun run patch` | Publishes `pool-v2` in the Registry, waits out the timelock, applies, rotates a fresh decoy, refunds the bounty, re-arms | [`src/patch.ts`](src/patch.ts) |
| `bun run govern` | Hands the tripwire to a 2-of-3 OpenZeppelin smart account (stellar-accounts v0.8.0, already on testnet), then proves one governor is refused and two can propose and cancel a patch. Later owner calls in `patch` sign through it | [`src/govern.ts`](src/govern.ts), [`src/lib/owner.ts`](src/lib/owner.ts) |
| `bun run govern:pq` | Hands ownership from that 2-of-3 account to a hybrid one: ML-DSA-65 (weight 2, Manatee Wallet's reviewed verifier) plus three Ed25519 (weight 1), threshold 4. Proves three Ed25519 keys alone, ML-DSA with one Ed25519, and a forged ML-DSA signature are refused | [`src/govern-pq.ts`](src/govern-pq.ts) |
| `bun run rehearsal` | A throwaway fleet on the vulnerable `pool-v1` build plus a funded reference exploit, for showing a successful claim live. Writes only `proofs/rehearsal.json` and refuses any other path; the main fleet and `proofs/testnet.json` are never touched. Point a build at it with `TRIPWIRE_ID` (API) and `VITE_TRIPWIRE_ID` (web), which shows a "Rehearsal fleet" marker | [`src/rehearsal.ts`](src/rehearsal.ts) |
| `bun run scene thief`, `bun run scene lp-exit`, `bun run scene refusals`, `bun run scene fund <C..>` | Scenes on the rehearsal fleet (`refusals`: greedy #5, copier #13 and #18, then the first committer claims): a thief drains a production pool without claiming (anyone can then `trip_breach` it from /fleet); on a frozen pool the LP withdraws while swap and deposit are refused with #1000; `fund` gives an exploit deployed by `stellar decoy hunt --no-claim` the tokens it deposits. Rehearsal only | [`src/rehearsal-act.ts`](src/rehearsal-act.ts) |
| `bun run owner-drill` | Live drill on the main fleet that never writes `proofs/testnet.json`: owner quorums without the ML-DSA key are refused, then ML-DSA plus two Ed25519 governors propose and cancel a patch | [`src/owner-drill.ts`](src/owner-drill.ts) |
| `bun run zk:rehearsal` | A separate throwaway fleet for anonymous claims, then the whole flow: ZK claimer deploy, note commits, announcement, exploit deployed by the claimer, a bb proof, and `claim_anon` sent by a relayer account that pays the fee, paying a fresh G address that never transacted. Simulates and records the cost of every deploy, upload and claim. Writes only `proofs/zk.json`, uses only `.decoy-zk-keys.json`, and refuses any other paths | [`src/zk-rehearsal.ts`](src/zk-rehearsal.ts), [design](../docs/zk-anonymous-claims.md) |
| `bun run zk:claim note <wasm>`, `commit`, `announce`, `upload <wasm>`, `deploy`, `claim <recipient> [--send]` | Hunter tool for anonymous claims: a private note (saved to the gitignored `.decoy-zk-note.json`), its commit from the hunter's account, then announce, upload, exploit deploy and claim through the relayer. The relayer refuses any claimer call whose simulation asks for a signature (no auth, or only the claimer's own, passes). `claim` rebuilds the tree from RPC, or from `DECOY_API`'s `/v1/zk/leaves` once RPC retention has passed, and accepts the leaves only if every recomputed root matches and the last equals the claimer's `latest_root`. It proves with nargo 1.0.0 and bb 6.1.0, the note on stdin and the witness in a 0700 temp dir deleted afterwards, verifies locally and simulates; `--send` submits | [`src/zk-claim.ts`](src/zk-claim.ts), [`src/lib/zk.ts`](src/lib/zk.ts), [`src/lib/auth-guard.ts`](src/lib/auth-guard.ts) |
| `bun run zk:hunter-fleet`, `bun run zk:hunter-fund <exploit>`, `bun run zk:hunter <step>` | The hunter flow against its own fleet: `zk:hunter-fleet` deploys an armed ZK fleet, the reviewed claimer and two filler leaves and stops; `zk:hunter` is `zk:claim` on that fleet; `zk:hunter-fund` lets the zk admin give a claimer-deployed exploit the decoy's reserves. Everything goes to `proofs/zk-hunter.json`, never `proofs/zk.json` | [`src/zk-rehearsal.ts`](src/zk-rehearsal.ts), [`src/zk-claim.ts`](src/zk-claim.ts) |
| `bun run test` (in `scripts/`) | The relayer auth guard (a crafted auth entry for the relayer is refused before anything is sent), leaf checks against the real testnet roots and a lying API, and a local proof whose argv and `ps` samples never show the note. Needs cargo; the proof test also needs nargo, noir-execute and bb | [`test/`](test) |

## verify

Public testnet RPC keeps about 7 days of transactions, so `verify` reads each transaction from RPC, then from Horizon (full history), and checks it against the envelope stored in `proofs/testnet.json`. It then reads live state: every pool's instance entry and its `ExternalRef(tripwire, tag)`, the tag hash history, the Registry entry, the frozen build's behaviour and TTLs, the muxed payout of the claim and the SEP-58 fields of the deployed Wasm. If `proofs/zk.json` exists it also checks the ZK fleet: its transactions, the `claim_anon` events, `Frozen(Claimed(claimer))`, the spent nullifier, the payout to a recipient that did not exist before, an empty claimer and the claimer's Wasm hash. If `proofs/zk-hunter.json` exists it checks the hunter run the same way, plus the order commit, announce, upload, deploy, claim, that only the commit came from another account than the relayer, and that the claimer deployed the exploit. Output on 2026-12-25 ended with `ALL CHECKS PASSED`; a trimmed run is in the [root README](../README.md#b-no-backend-at-all).

## build:release

Packs `contracts/` (the files git tracks) into `proofs/source/decoy-contracts-<sha>.tar.gz` with GNU tar inside the pinned image (sorted names, zero times and owners, fixed modes, `gzip -n`), so the same tree always gives the same bytes. It then builds `tripwire`, `pool-v1`, `pool-v2` and `pool-frozen` from that archive in `docker.io/stellar/stellar-cli@sha256:33c46c03…` (30.1.0, linux/arm64, rustc 1.100.1), one `stellar contract build --locked --package <crate>` each, with the SEP-58 fields passed as `--meta`. It writes the Wasm over the local builds and records image, archive, sha256 and hashes in `proofs/source/release.json`. `deploy` checks every uploaded hash against that file.

## reproduce

Checks the archive's sha256, says whether `contracts/` still packs to it, rebuilds the four contracts from the archive in the recorded image and compares each hash with `wasm` in `proofs/testnet.json`. It prints `ok` or `DIFF` per line and exits non-zero on any difference. For an independent check that reads only the chain, install the [SDF verify plugin](https://github.com/stellar-experimental/stellar-contract-verify-plugin) and run `stellar contract verify --id <contract> --network testnet --source-uri proofs/source/<archive>`.

## The stellar decoy plugin

The Stellar CLI runs any `stellar-*` executable on `PATH` as a subcommand and passes its network and identity. [`bin/stellar-decoy`](bin/stellar-decoy) is that executable; all signing goes through `stellar contract invoke`, so keys never touch the script.

```sh
export PATH="$PWD/scripts/bin:$PATH"
stellar decoy status            # fleet, bounty and status (simulation only)
stellar decoy scaffold my-exploit   # copy the reference exploit to start from
```

`stellar decoy hunt` takes the built exploit Wasm and commits, deploys, waits a ledger, simulates and claims; `stellar decoy claim` reveals a commit made earlier. `stellar decoy` with no arguments prints every flag.

Checked on 2026-12-24: `status` printed `status "Armed"` and `fleet 3 pools on tag "decoy-pool"`; `scaffold` produced a crate that `stellar contract build` turned into a 3,169 byte Wasm.

## Standalone keeper

No Docker and no database: `bun run keeper` watches the fleet in `proofs/testnet.json` and uses a fresh friendbot key unless `KEEPER_SECRET` is set. It never needs the owner key. In the standalone drill it froze a drained fleet 2 ledgers after the drain (tx `5ad491b2…`).

## Redeploying

`bun run demo` rewrites `proofs/testnet.json`. In December 2026 testnet rent was spiked (live state above its target) and a first upload of an 8.5 KB Wasm cost about 3,171 XLM, so the four uploads need more than one friendbot account holds; [`src/lib/chain.ts`](src/lib/chain.ts) uploads through `stellar contract upload`, which wraps the fee in a fee bump, and tops accounts up by merging friendbot accounts. Deploy keys are written to the git-ignored `.decoy-keys.json`. Judges do not need to redeploy: `bun run verify` checks the existing deployment.
