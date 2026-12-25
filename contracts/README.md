<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy contracts

**The tripwire, the pools that share its CAP-85 tag, and the exploits that prove it works.**

Rust workspace on `soroban-sdk` 30.0.0 for Stellar protocol 30. One tripwire contract owns the tag `decoy-pool`; every pool is created on `ContractExecutable::ExternalRef(tripwire, tag)`, so one call can upgrade or freeze all of them.

![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-49%20passing-4DB6D6)
![clippy](https://img.shields.io/badge/clippy-deny%20warnings-0B2A3D)

[Root README](../README.md) · [Proofs](../proofs/testnet.json)

</div>

## Contents

- [Crates](#crates)
- [The tripwire](#the-tripwire)
- [Pools](#pools)
- [Error codes](#error-codes)
- [Events](#events)
- [Tests](#tests)
- [Build and test](#build-and-test)
- [Deployed hashes](#deployed-hashes)
- [Design notes](#design-notes)

## Crates

| Crate | Role | Deployed |
|---|---|---|
| [`tripwire`](tripwire/src/lib.rs) | Owns the tag, holds the bounty, runs `claim`, `trip_breach`, patches and keepalive | Yes |
| [`pool-core`](pool-core/src/lib.rs) | Shared AMM logic: deposit, swap, withdraw, value per share | Library |
| [`pool-v1`](pool-v1/src/lib.rs) | The first live build, with a planted bug: `withdraw` burns shares before dividing | Yes, then patched |
| [`pool-v2`](pool-v2/src/lib.rs) | The patched build, published to the Stellar Registry as `decoy-pool@0.2.2` | Yes, live |
| [`pool-frozen`](pool-frozen/src/lib.rs) | Swap and deposit refuse with `#1000 EnforcedPause`; withdraw works | Yes, as the freeze target |
| [`exploit-demo`](exploit-demo/src/lib.rs) | The reference exploit: `run(target)` drains the decoy through the planted bug | Yes, by the demo |
| [`exploit-greedy`](exploit-greedy/src/lib.rs) | Drains the decoy and a production pool; `claim` must refuse it | Yes, by the demo |
| [`registry-mock`](registry-mock/src/lib.rs) | Test fixture with the Registry's `fetch_hash` ABI | Never |
| [`vault-mock`](vault-mock/src/lib.rs), [`vault-exploit`](vault-exploit/src/lib.rs) | A single-asset share vault with the same bug, to show the tripwire is not tied to an AMM | Never |
| [`test-exploits`](test-exploits/src/lib.rs) | Exploit fixtures selected by mode | Never |
| [`tests`](tests/src/lib.rs) | Integration tests across all of the above | Never |

## The tripwire

| Function | Who | What |
|---|---|---|
| [`__constructor`](tripwire/src/lib.rs#L405) | deployer | Sets owner, tag, frozen hash, bounty token and amount, Registry, patch delay (capped at 30 days) |
| [`deploy_fleet`](tripwire/src/lib.rs#L458) | owner | Points the tag at the live hash and creates pools on `ExternalRef` |
| [`rotate_decoy`](tripwire/src/lib.rs#L499) | owner | Replaces pool 0 with a fresh decoy on the same tag |
| [`poke`](tripwire/src/lib.rs#L527) | anyone | Raises a pool's checkpoint when its value per share rose; never lowers it |
| [`commit`](tripwire/src/lib.rs#L542) | hunter | Stores `sha256(hunter, exploit, salt)` and the first hunter for the exploit's Wasm hash |
| [`claim`](tripwire/src/lib.rs#L566) | hunter | Runs the exploit on the decoy, checks the result, freezes the fleet, pays the bounty |
| [`claim_to`](tripwire/src/lib.rs#L574) | hunter | `claim`, paying the bounty to any G, M, C or W address (CAP-84), such as an exchange deposit. The hunter's signature covers `to` |
| [`trip_breach`](tripwire/src/lib.rs#L586) | anyone | Freezes the fleet if a pool sits below its checkpoint |
| [`propose_patch`](tripwire/src/lib.rs#L598) | owner | Queues a hash and version behind the timelock |
| [`apply_patch`](tripwire/src/lib.rs#L638) | anyone, once due | Installs the hash only if the Registry lists it for that version, then re-checkpoints and re-arms |
| [`transfer_ownership`](tripwire/src/lib.rs#L677), [`accept_ownership`](tripwire/src/lib.rs#L708) | owner, new owner | Two-step ownership with OpenZeppelin names and events |
| [`bump`](tripwire/src/lib.rs#L726) | anyone | Extends the instance, tag, live and frozen code, checkpoints and every pool |
| [`commitment_of`](tripwire/src/lib.rs#L747), [`committed_at`](tripwire/src/lib.rs#L757), [`status`](tripwire/src/lib.rs#L808), [`versions`](tripwire/src/lib.rs#L781), [`fleet`](tripwire/src/lib.rs#L804), [`config`](tripwire/src/lib.rs#L206) | anyone | Reads |

`claim` in order ([source](tripwire/src/lib.rs#L566)):

1. Hunter signature, fleet armed, commit present and at least one ledger old.
2. The exploit is a Wasm contract and this hunter committed its hash first.
3. Bounty funded, every pool resolves to the tag hash, no production pool already below its checkpoint.
4. Snapshot every pool's value per share, call `exploit.run(decoy)`.
5. The decoy must have fallen and every production pool must not have; otherwise the whole transaction reverts.
6. Repoint the tag to the frozen build, then transfer the bounty.

## Pools

Every pool exposes `decoy_health() -> (U256, U256)`, value per share as a fraction, plus `paused()` and `version()`. The tripwire compares fractions by cross-multiplying in `U256` ([`fell`](pool-core/src/lib.rs#L279)), so there is no rounding.

The first deposit locks [`MIN_LIQUIDITY = 1000`](pool-core/src/lib.rs#L52) shares that nobody holds and refuses tiny seeds, so value per share cannot be reset by an exit and re-deposit. `deposit` takes a `min_shares` bound against front-run seeds.

The planted bug lives in [`pool-core`](pool-core/src/lib.rs#L38): `WithdrawMode::BurnFirst` divides by `S - shares` instead of `S`. `pool-v1` uses it; `pool-v2` uses `Floor`.

## Error codes

Tripwire ([`TripError`](tripwire/src/lib.rs#L99)):

| Code | Name | Meaning |
|---|---|---|
| 1 | NotArmed | The fleet is frozen or patching |
| 2 | NotIdentical | A pool does not resolve to the tag hash |
| 3 | ProductionAlreadyBreached | A production pool already fell; use `trip_breach` |
| 4 | NotBreached | The exploit did not lower the decoy |
| 5 | GreedyExploit | The exploit also lowered a production pool |
| 6 | NotInFleet | The pool is not a fleet member |
| 7 | NoBreach | `trip_breach` on a healthy pool |
| 8 | TooEarly | The patch timelock has not passed |
| 9 | UnpublishedWasm | The Registry does not list this hash for this version |
| 10 | BountyUnfunded | The tripwire holds less than the bounty |
| 11 | NoPending | No patch queued |
| 12 | FleetFull | Fleet size cap reached |
| 13 | NoCommit | No commit for this hunter, exploit and salt |
| 14 | CommitTooFresh | Claim in the same ledger as the commit |
| 15 | InvalidConfig | Constructor arguments out of range |
| 17 | EmptyFleet | No pools |
| 18 | NotFirstCommit | Another hunter committed to this Wasm first |
| 19 | NotWasmExploit | The exploit is not a Wasm contract |
| 2200, 2201, 2203 | Ownership | OpenZeppelin role-transfer codes |

Pools ([`PoolError`](pool-core/src/lib.rs#L22)): 2 Slippage, 3 ZeroAmount, 4 Insufficient, 5 TooLarge, 1000 EnforcedPause (the OpenZeppelin Pausable code).

## Events

`FleetDeployed`, `DecoyRotated`, `Committed`, `Claimed`, `FleetFrozen`, `PatchProposed`, `PatchCancelled`, `PatchApplied`, `OwnershipTransfer`, `OwnershipTransferCompleted` ([definitions](tripwire/src/lib.rs#L126)). The backend indexes them and maps each to a monitor.

## Tests

49 integration tests in [`tests/src`](tests/src), all on the real contracts with test tokens and the Registry fixture:

| File | Covers |
|---|---|
| [`claim.rs`](tests/src/claim.rs) | The claim path and every refusal: no commit, same ledger, copied exploit, recommit, missing signature, greedy exploit, no breach, unfunded, front-runners, and `claim_to` paying a `W` address or refusing a destination the hunter did not sign |
| [`fleet.rs`](tests/src/fleet.rs) | One tag for the whole fleet, frozen build keeps withdraw open, foreign contracts on the tag, poke, trip_breach, config limits |
| [`patch.rs`](tests/src/patch.rs) | Timelock, Registry gate, wrong version, cancel, permissionless apply, rotation, patch that would hide a breach |
| [`ttl.rs`](tests/src/ttl.rs) | `bump` without auth, a week of rent at most on hot paths, freeze after weeks of quiet |
| [`admin.rs`](tests/src/admin.rs) | Two-step ownership, expiry, cancel |
| [`generic.rs`](tests/src/generic.rs) | A vault fleet claims and freezes with the same tripwire |
| [`invariant.rs`](tests/src/invariant.rs) | Value per share invariants |
| [`fleet_props.rs`](tests/src/fleet_props.rs) | Random sequences of trades, pokes, breach trips, empty and real claims: the bounty is paid once and exactly, a freeze sticks and covers every pool, honest trading never trips |

## Build and test

```sh
cd contracts
stellar contract build
cargo test
cargo clippy
```

`rust-toolchain.toml` pins the toolchain and the `wasm32v1-none` target. Check with `stellar contract build`, `cargo fmt --check`, `cargo clippy -- -D warnings` and `cargo test`.

## Deployed hashes

| Build | Hash |
|---|---|
| tripwire | `967c01146fe65614d1ec8f5201907669a62b8e4925d6e99cbd5e6f37d362dc59` |
| pool_v1 | `5d7e6e3c0929b473f9b92f26941f0634fe389b5227d1b0d08ecabd6d12cef6e5` |
| pool_v2 | `c93d304b7a363a51c70230b08ace25dc8ec22b24d6e597521630d31bc8765d80` |
| pool_frozen | `e9645af7e66470819b321a1af67fa9b537f0867a62f493c060930716cd51d886` |

**Reproduce them (SEP-58).** Each deployed Wasm is built inside the official, digest-pinned `docker.io/stellar/stellar-cli` 30.1.0 image (rustc 1.100.1) from a source archive of this folder, and records how in its `contractmetav0`: `bldimg`, `bldopt=--locked`, `bldopt=--package=<crate>` and `source_sha256` (see [SEP-58](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0058.md)). The archive is [`proofs/source/`](../proofs/source), and GNU tar in the same image packs it byte for byte from `contracts/`. `bun run reproduce` rebuilds all four in that image and compares; `stellar contract verify --id <contract> --network testnet` with the [SDF verify plugin](https://github.com/stellar-experimental/stellar-contract-verify-plugin) does the same from the chain alone. Any host with Docker works.

Addresses are in the [root README](../README.md#live-deployment) and [`proofs/testnet.json`](../proofs/testnet.json).

## Design notes

- **Why Ownable and Pausable are written here.** OpenZeppelin's Stellar library 0.8.0 requires `soroban-sdk` ^28, and this workspace is on 30.0.0 for protocol 30. The tripwire keeps OpenZeppelin's function names, events and error codes so OZ-aware tools still read it.
- **Freeze is the last step that touches pools.** A claim never leaves a pool half on the old build.
- **Rent.** Hot paths extend only when under a day is left, to 7 days, because testnet rent was spiked in December 2026. `bump` is permissionless and the backend calls it.
- **No `renounce_ownership`.** Without an owner no patch could re-arm a frozen fleet.
