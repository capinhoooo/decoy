<div align="center">

<img src="web/public/brand/mark.svg" alt="Decoy" width="120" height="120" />

# Decoy

**On Stellar, the hack is the off switch.**

Decoy is an on-chain bug bounty that is also a circuit breaker. A fleet of pools shares one executable through a CAP-85 tag. One pool is a funded decoy. A whitehat who breaks the decoy calls `claim`, and in that single transaction the exploit runs, the contract checks that only the decoy lost value, pays the bounty, and repoints the shared tag to a frozen build, so every pool in the fleet stops taking swaps and deposits while withdrawals stay open. Patches come back through a timelock and are applied only if the Stellar Registry lists the same Wasm hash. A permissionless keeper freezes the fleet if anyone drains a pool without claiming.

![network](https://img.shields.io/badge/network-Stellar%20testnet-0B2A3D)
![protocol](https://img.shields.io/badge/protocol-30%20Bell-0B2A3D)
![CAP 85](https://img.shields.io/badge/CAP%2085-shared%20executables-1E7EA0)
![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-252%20passing-4DB6D6)
![license](https://img.shields.io/badge/license-Apache%202.0-4DB6D6)

Run it: [one command](#run-locally) · Check it without us: [`bun run verify`](#b-no-backend-at-all) · [Proofs](proofs/testnet.json)

</div>

## Contents

- [The problem](#the-problem)
- [The solution](#the-solution)
- [What each party gets](#what-each-party-gets)
- [Adopt Decoy](#adopt-decoy)
- [Try it in two minutes](#try-it-in-two-minutes)
- [The full lifecycle, one real claim](#the-full-lifecycle-one-real-claim)
- [Live deployment](#live-deployment)
- [Live evidence](#live-evidence)
- [The stack](#the-stack)
- [How Stellar is used](#how-stellar-is-used)
- [Repo layout](#repo-layout)
- [Run locally](#run-locally)
- [If something is down](#if-something-is-down)
- [Architecture](#architecture)
- [Claims and how to check them](#claims-and-how-to-check-them)
- [What it costs](#what-it-costs)
- [What is real and what is not](#what-is-real-and-what-is-not)
- [Security](#security)
- [Hackathon](#hackathon)
- [Screenshots](#screenshots)
- [Disclaimers, license, AI use](#disclaimers)

## The problem

A protocol that deploys many copies of the same contract (pools, vaults, accounts) ships the same bug to every copy. When someone finds it, three things go wrong at once: the finder has no guaranteed way to get paid, every copy is exposed until each one is patched, and the patch itself is a trusted admin upgrade that users have to take on faith.

| What we found | Source | Date |
|---|---|---|
| CAP-85 adds an executable type "that refers to an entry managed by another contract, thus allowing for atomic upgrades of many contracts at once." The owner contract stores the Wasm hash under a tag. | [CAP-85, Externally managed contract executables](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0085.md) (Final, protocol 28) | read 2026-12-24 |
| The same mechanism that upgrades a fleet in one call can also stop it in one call: point the tag at a build that refuses swaps and deposits. | [`freeze`](contracts/tripwire/src/lib.rs#L268) is one `executable_refs().set` | built 2026-12-22 |
| A claim that pays the hunter must not be copyable from the mempool. A plain "first valid exploit wins" lets a watcher replay it. | [Hydra, Breidenbach et al., USENIX Security 2018](https://www.usenix.org/conference/usenixsecurity18/presentation/breindenbach) | 2026-12-23 |
| SDF listed "fleet upgrades via P28 shared executables" among the hackathon's ideas. Other entries build fleet upgrades; Decoy uses the tag as a kill switch tied to an on-chain bounty. | [Full Orbit ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas) | read 2026-12-21 |
| A patch should not need trust in the owner's key alone. The Stellar Registry publishes Wasm hashes by name and version. | [`apply_patch`](contracts/tripwire/src/lib.rs#L614) refuses any hash the Registry does not list | 2026-12-22 |

## The solution

1. **One tag, one fleet.** The tripwire contract owns the CAP-85 tag `decoy-pool`. Every pool is created with `ContractExecutable::ExternalRef(tripwire, "decoy-pool")` ([`deploy_fleet`](contracts/tripwire/src/lib.rs#L377)), so all of them run whatever Wasm the tag points at. Pool 0 is the decoy and holds real liquidity.
2. **Commit, then claim.** A hunter first commits `sha256(hunter, exploit, salt)` together with the exploit's Wasm hash ([`commit`](contracts/tripwire/src/lib.rs#L461)). The first hunter to commit a given Wasm hash owns it. One ledger later the hunter reveals in [`claim`](contracts/tripwire/src/lib.rs#L485).
3. **The claim is the proof.** `claim` snapshots value per share of every pool, calls the exploit's `run(decoy)`, and checks the result: the decoy must have fallen (else `#4 NotBreached`) and no production pool may have moved (else `#5 GreedyExploit`, and the whole transaction rolls back).
4. **Pay and freeze in the same transaction.** On success it repoints the tag to `pool_frozen`, then pays the bounty. Swaps and deposits now refuse with `#1000 EnforcedPause`; withdraw keeps working on every pool.
5. **Keeper for thieves.** A thief who drains a pool without claiming leaves it below its checkpoint. [`trip_breach`](contracts/tripwire/src/lib.rs#L562) is permissionless and freezes the fleet; the backend keeper calls it automatically.
6. **Patch through a timelock and the Registry.** The owner proposes a new hash ([`propose_patch`](contracts/tripwire/src/lib.rs#L574)), waits `patch_delay_secs`, and [`apply_patch`](contracts/tripwire/src/lib.rs#L614) installs it only if the Stellar Registry lists that exact hash for that version. Then a fresh decoy is rotated in.
7. **Keep it alive.** Rent is real on Soroban. [`bump`](contracts/tripwire/src/lib.rs#L702) is permissionless and extends the tag, code and every pool; the backend keepalive worker calls it.
8. **Hunter tools.** A `stellar decoy` CLI plugin, a reference exploit to copy, and a browser flow that simulates every claim before it can be sent.

In plain terms:

- A whitehat gets paid by the contract, in the same transaction that proves the bug, with no triage and no negotiation.
- The moment the bug is proven, every copy of the code stops, not just the one that was hit.
- Liquidity providers can always withdraw.
- The fix comes back only after a public delay and only as a hash anyone can check in the Registry.

## What each party gets

| Party | What they get |
|---|---|
| Protocol team | A bounty that cannot be withheld, an automatic fleet-wide stop on the first proven exploit, and a patch path that is public, delayed and Registry-checked. |
| Whitehat hunter | Payment by contract, front-running protection through commit and reveal, a CLI plugin, a reference exploit and a browser flow that simulates before sending. |
| Liquidity provider | Withdraw stays open on a frozen pool, proven on testnet (tx `e7a06393…`). |
| Keeper (anyone) | `poke`, `trip_breach` and `bump` are permissionless; the backend runs them, and anyone can from the web or CLI. |
| Anyone verifying | `bun run verify` reads public testnet RPC with no key and checks every claim in this README. |

