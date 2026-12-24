<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy contracts

**The tripwire, the pools that share its CAP-85 tag, and the exploits that prove it works.**

Rust workspace on `soroban-sdk` 30.0.0 for Stellar protocol 30. One tripwire contract owns the tag `decoy-pool`; every pool is created on `ContractExecutable::ExternalRef(tripwire, tag)`, so one call can upgrade or freeze all of them.

![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-47%20passing-4DB6D6)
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
| [`pool-v2`](pool-v2/src/lib.rs) | The patched build, published to the Stellar Registry as `decoy-pool@0.2.1` | Yes, live |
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
| [`__constructor`](tripwire/src/lib.rs#L324) | deployer | Sets owner, tag, frozen hash, bounty token and amount, Registry, patch delay (capped at 30 days) |
| [`deploy_fleet`](tripwire/src/lib.rs#L377) | owner | Points the tag at the live hash and creates pools on `ExternalRef` |
| [`rotate_decoy`](tripwire/src/lib.rs#L418) | owner | Replaces pool 0 with a fresh decoy on the same tag |
| [`poke`](tripwire/src/lib.rs#L446) | anyone | Raises a pool's checkpoint when its value per share rose; never lowers it |
| [`commit`](tripwire/src/lib.rs#L461) | hunter | Stores `sha256(hunter, exploit, salt)` and the first hunter for the exploit's Wasm hash |
| [`claim`](tripwire/src/lib.rs#L485) | hunter | Runs the exploit on the decoy, checks the result, freezes the fleet, pays the bounty |
| [`trip_breach`](tripwire/src/lib.rs#L562) | anyone | Freezes the fleet if a pool sits below its checkpoint |
| [`propose_patch`](tripwire/src/lib.rs#L574) | owner | Queues a hash and version behind the timelock |
| [`apply_patch`](tripwire/src/lib.rs#L614) | anyone, once due | Installs the hash only if the Registry lists it for that version, then re-checkpoints and re-arms |
| [`transfer_ownership`](tripwire/src/lib.rs#L653), [`accept_ownership`](tripwire/src/lib.rs#L684) | owner, new owner | Two-step ownership with OpenZeppelin names and events |
| [`bump`](tripwire/src/lib.rs#L702) | anyone | Extends the instance, tag, live and frozen code, checkpoints and every pool |
| [`commitment_of`](tripwire/src/lib.rs#L723), [`committed_at`](tripwire/src/lib.rs#L733), [`status`](tripwire/src/lib.rs#L784), [`versions`](tripwire/src/lib.rs#L757), [`fleet`](tripwire/src/lib.rs#L780), [`config`](tripwire/src/lib.rs#L792) | anyone | Reads |

`claim` in order ([source](tripwire/src/lib.rs#L485)):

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

47 integration tests in [`tests/src`](tests/src), all on the real contracts with test tokens and the Registry fixture:

| File | Covers |
|---|---|
| [`claim.rs`](tests/src/claim.rs) | The claim path and every refusal: no commit, same ledger, copied exploit, recommit, missing signature, greedy exploit, no breach, unfunded, front-runners |
| [`fleet.rs`](tests/src/fleet.rs) | One tag for the whole fleet, frozen build keeps withdraw open, foreign contracts on the tag, poke, trip_breach, config limits |
| [`patch.rs`](tests/src/patch.rs) | Timelock, Registry gate, wrong version, cancel, permissionless apply, rotation, patch that would hide a breach |
| [`ttl.rs`](tests/src/ttl.rs) | `bump` without auth, a week of rent at most on hot paths, freeze after weeks of quiet |
| [`admin.rs`](tests/src/admin.rs) | Two-step ownership, expiry, cancel |
| [`generic.rs`](tests/src/generic.rs) | A vault fleet claims and freezes with the same tripwire |
| [`invariant.rs`](tests/src/invariant.rs) | Value per share invariants |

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
| tripwire | `d7eff680bcb42dced334fc789135c8c05bfed423ce10702e7ad5fd4eac7a254a` |
| pool_v1 | `be5112c0bbfb0c26b3478ae52be23f9274a2675a5571e274a7f45830ca6d0b5e` |
| pool_v2 | `3cc5c13f191b9b3ba19559282b9bf9dff2a701b068582a4648c781fb2ae2eb5d` |
| pool_frozen | `bd96a383ed4922614d8bc1c16d0c548d9c9431dccb566870636d0ee77f9f0373` |

Addresses are in the [root README](../README.md#live-deployment) and [`proofs/testnet.json`](../proofs/testnet.json).

## Design notes

- **Why Ownable and Pausable are written here.** OpenZeppelin's Stellar library 0.8.0 requires `soroban-sdk` ^28, and this workspace is on 30.0.0 for protocol 30. The tripwire keeps OpenZeppelin's function names, events and error codes so OZ-aware tools still read it.
- **Freeze is the last step that touches pools.** A claim never leaves a pool half on the old build.
- **Rent.** Hot paths extend only when under a day is left, to 7 days, because testnet rent was spiked in December 2026. `bump` is permissionless and the backend calls it.
- **No `renounce_ownership`.** Without an owner no patch could re-arm a frozen fleet.
