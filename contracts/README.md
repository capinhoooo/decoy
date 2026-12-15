<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy contracts

**The tripwire, the pools that share its CAP-85 tag, and the exploits that prove it works.**

Rust workspace on `soroban-sdk` 30.0.0 for Stellar protocol 30. One tripwire contract owns the tag `decoy-pool`; every pool is created on `ContractExecutable::ExternalRef(tripwire, tag)`, so one call can upgrade or freeze all of them.

![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-46%20passing-4DB6D6)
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

