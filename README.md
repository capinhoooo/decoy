<div align="center">

<img src="web/public/brand/mark.svg" alt="Decoy" width="120" height="120" />

# Decoy

**On Stellar, the hack is the off switch.**

Decoy is an on-chain bug bounty that is also a circuit breaker. A fleet of pools shares one executable through a CAP-85 tag. One pool is a funded decoy. A whitehat who breaks the decoy calls `claim`, and in that single transaction the exploit runs, the contract checks that only the decoy lost value, pays the bounty, and repoints the shared tag to a frozen build, so every pool in the fleet stops taking swaps and deposits while withdrawals stay open. Patches come back through a timelock and are applied only if the Stellar Registry lists the same Wasm hash. A permissionless keeper freezes the fleet if anyone drains a pool without claiming. Hunters who would rather not be named can [claim anonymously](docs/zk-anonymous-claims.md): a zero-knowledge proof made in the browser, one signed commit, and a relayer for the rest, with the bounty paid to a brand-new account.

![network](https://img.shields.io/badge/network-Stellar%20testnet-0B2A3D)
![protocol](https://img.shields.io/badge/protocol-30%20Bell-0B2A3D)
![CAP 85](https://img.shields.io/badge/CAP%2085-shared%20executables-1E7EA0)
![soroban sdk](https://img.shields.io/badge/soroban%20sdk-30.0.0-1E7EA0)
![tests](https://img.shields.io/badge/tests-675%20passing-4DB6D6)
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
| The same mechanism that upgrades a fleet in one call can also stop it in one call: point the tag at a build that refuses swaps and deposits. | [`freeze`](contracts/tripwire/src/lib.rs#L349) is one `executable_refs().set` | built 2026-12-22 |
| A claim that pays the hunter must not be copyable from the mempool. A plain "first valid exploit wins" lets a watcher replay it. | [Hydra, Breidenbach et al., USENIX Security 2018](https://www.usenix.org/conference/usenixsecurity18/presentation/breindenbach) | 2026-12-23 |
| SDF listed "fleet upgrades via P28 shared executables" among the hackathon's ideas. Other entries build fleet upgrades; Decoy uses the tag as a kill switch tied to an on-chain bounty. | [Full Orbit ideas](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas) | read 2026-12-21 |
| A patch should not need trust in the owner's key alone. The Stellar Registry publishes Wasm hashes by name and version. | [`apply_patch`](contracts/tripwire/src/lib.rs#L638) refuses any hash the Registry does not list | 2026-12-22 |

## The solution

1. **One tag, one fleet.** The tripwire contract owns the CAP-85 tag `decoy-pool`. Every pool is created with `ContractExecutable::ExternalRef(tripwire, "decoy-pool")` ([`deploy_fleet`](contracts/tripwire/src/lib.rs#L458)), so all of them run whatever Wasm the tag points at. Pool 0 is the decoy and holds real liquidity.
2. **Commit, then claim.** A hunter first commits `sha256(hunter, exploit, salt)` together with the exploit's Wasm hash ([`commit`](contracts/tripwire/src/lib.rs#L542)). The first hunter to commit a given Wasm hash owns it. One ledger later the hunter reveals in [`claim`](contracts/tripwire/src/lib.rs#L566).
3. **The claim is the proof.** `claim` snapshots value per share of every pool, calls the exploit's `run(decoy)`, and checks the result: the decoy must have fallen (else `#4 NotBreached`) and no production pool may have moved (else `#5 GreedyExploit`, and the whole transaction rolls back).
4. **Pay and freeze in the same transaction.** On success it repoints the tag to `pool_frozen`, then pays the bounty. Swaps and deposits now refuse with `#1000 EnforcedPause`; withdraw keeps working on every pool.
5. **Keeper for thieves.** A thief who drains a pool without claiming leaves it below its checkpoint. [`trip_breach`](contracts/tripwire/src/lib.rs#L586) is permissionless and freezes the fleet; the backend keeper calls it automatically.
6. **Patch through a timelock and the Registry.** The owner proposes a new hash ([`propose_patch`](contracts/tripwire/src/lib.rs#L598)), waits `patch_delay_secs`, and [`apply_patch`](contracts/tripwire/src/lib.rs#L638) installs it only if the Stellar Registry lists that exact hash for that version. Then a fresh decoy is rotated in.
7. **Keep it alive.** Rent is real on Soroban. [`bump`](contracts/tripwire/src/lib.rs#L726) is permissionless and extends the tag, code and every pool; the backend keepalive worker calls it.
8. **Hunter tools.** A `stellar decoy` CLI plugin, a reference exploit to copy, and a browser flow that simulates every claim before it can be sent.

In plain terms:

- A whitehat gets paid by the contract, in the same transaction that proves the bug, with no triage and no negotiation.
- The moment the bug is proven, every copy of the code stops, not just the one that was hit.
- Liquidity providers can always withdraw.
- The fix comes back only after a public delay and only as a hash anyone can check in the Registry.

## What each party gets

| Party | What they get |
|---|---|
| Protocol team | A bounty that cannot be withheld, an automatic fleet-wide stop on the first proven exploit, and a patch path that is public, delayed and Registry-checked. Optionally, a GitHub App files a private vulnerability report in your repo for each successful claim, with the exploit, the claim transaction and the events as the proof of concept ([setup](backend/README.md#github-vulnerability-reports)). |
| Whitehat hunter | Payment by contract, front-running protection through commit and reveal, a CLI plugin, a reference exploit and a browser flow that simulates before sending. If being named is a risk, an anonymous claim at [/zk/claim](https://decoy-web.decoy-backend.workers.dev/zk/claim): the proof is made in the browser, the hunter signs only a commit, and the bounty goes to a fresh address. |
| Liquidity provider | Withdraw stays open on a frozen pool, proven on testnet (tx `e7a06393…`). |
| Keeper (anyone) | `poke`, `trip_breach` and `bump` are permissionless; the backend runs them, and anyone can from the web or CLI. |
| Anyone verifying | `bun run verify` reads public testnet RPC with no key and checks every claim in this README. |

## Adopt Decoy

Decoy is for any Soroban protocol that runs many copies of one contract and can state one number that must never fall: an AMM's pools, a vault's share classes, a lending market per asset. The tripwire is not tied to the demo AMM; the same contract claims and freezes a fleet of ERC-4626 style vaults in [`vault_fleet_claim_pays_and_freezes_with_the_same_tripwire`](contracts/tests/src/generic.rs#L16).

### What your contract adds

One read the tripwire calls to judge a breach, and one it reports:

```rust
/// Value per share as a fraction. Must never fall unless value really left the contract.
pub fn decoy_health(env: Env) -> (U256, U256) {
    let u = |x: i128| U256::from_u128(&env, x as u128);
    (u(total_assets(&env)), u(total_shares(&env)))
}

pub fn version(_env: Env) -> u32 { 2 }
```

That is the [vault fixture's](contracts/vault-mock/src/lib.rs#L82) implementation; the demo pools return reserves over shares ([`pool-v2`](contracts/pool-v2/src/lib.rs#L54)). Expose `paused()` as well if your users or tools read OpenZeppelin's Pausable.

### What you ship next to it

| Build | Rule |
|---|---|
| Your live build | Unchanged logic plus `decoy_health` |
| A frozen build of the same code | Calls that bring value in or move it around (swap, deposit, borrow) refuse with `#1000 EnforcedPause`; every exit (withdraw, repay, redeem) keeps working. [`pool-frozen`](contracts/pool-frozen/src/lib.rs) is the pattern. |
| A first-deposit guard | Lock a minimum of shares on the first deposit so the invariant cannot be reset on an empty contract ([`MIN_LIQUIDITY`](contracts/pool-core/src/lib.rs#L52)) |

### How your contracts join

| Path | How | Status |
|---|---|---|
| New deployments | The tripwire creates them on `ExternalRef(tripwire, your_tag)` with `deploy_fleet(count, init_args, salt)`. They are fleet members: checked in every claim, watched by `poke` and `trip_breach`. | Live on testnet, tested |
| Existing upgradeable contracts | CAP-85 adds `update_current_contract_executable_ref`, and the CAP says contracts "may freely change executable between the direct Wasm hash and executable reference". In `soroban-sdk` 30 that is one call in your upgrade function: `env.deployer().update_current_contract(ContractExecutable::ExternalRef(ContractExecutableRef { owner: tripwire, tag }))`. The contract then runs the tag's code, so it follows every patch and every freeze. | Works today, but the tripwire does not yet treat it as a fleet member: `poke` and `trip_breach` refuse it with `#6 NotInFleet` ([test](contracts/tests/src/fleet.rs#L65)), so a theft from it is not tripped automatically. An `enroll` entry point is planned. |

### Against SDF's DeFi security standards

The value worth guarding is growing: real-world assets on Stellar passed $5 billion in November 2026, 12.7% of all tokenized RWAs, and quarterly volume reached $33.2 billion ([SDF Q3 2026](https://stellar.org/blog/foundation-news/q3-2026-the-rail-put-to-work)). SDF itself shipped Quorum Freeze this year, a network-level way to freeze compromised entries; Decoy is the protocol-level counterpart that a team runs without asking validators.

SDF's [Stellar DeFi Security Standards and Best Practices](https://stellar.org/blog/ecosystem/stellar-defi-security-standards-and-best-practices) (July 2026) lists what protocols holding user funds should run. Decoy is a working piece of that list:

| The standard asks for | Decoy |
|---|---|
| A standing bug bounty "scaled so the reward for a critical finding is meaningful relative to what an attacker could extract" | The bounty sits in the tripwire and is paid by the contract, not by a team that can stall. You size it; see [What it does not catch](#what-it-does-not-catch). |
| Circuit breakers: "build them, test them, and know who can pull the lever" | The claim itself is the lever, and anyone can pull `trip_breach` on a drained pool. Both are tested and were drilled on testnet ([Proofs](web/src/routes/proofs.tsx)). |
| Monitoring with "the ability to trigger a pause on the strength of an alert" | The keeper checks every pool's value per share and freezes the fleet itself: every 15 minutes on the live Cloudflare deployment (a Cron Trigger), every 5 minutes in the Docker setup. |
| Timelocks on non-urgent privileged changes | `propose_patch` then `apply_patch` after `patch_delay_secs`, in public, and only a `propose_patch` signed by ML-DSA-65 plus 2 of 3 Ed25519 governors through an OpenZeppelin smart account. |
| Emergency powers that are narrow and documented | A freeze only repoints the tag to a frozen build of the same code: deposits and swaps stop, withdrawals stay open, nobody gains custody. |
| Audit-to-deployment parity: "the code running in production should be the code that was reviewed" | Every deployed Wasm records a SEP-58 reproducible build (pinned official `stellar-cli` image, `--locked`, the sha256 of this repo's source archive). SDF's `stellar contract verify --id <contract>` rebuilds it from the chain alone and reports `Verified`; `/v1/verify` checks the same fields live, plus the Registry ([how](contracts/README.md#deployed-hashes)). |
| A published disclosure policy | [Reporting a vulnerability](#reporting-a-vulnerability) |

### What you trust, and what you do not

- **You hand code control to the tag owner.** The SDK says it plainly: with `ExternalRef`, "the owner now controls and can update the Wasm of the current contract." Decoy limits that power: a patch waits `patch_delay_secs` (capped at 30 days) in public, applies only if the Stellar Registry lists the exact hash for that version, and refuses to re-arm over a breach nobody tripped. And no single key holds that power, classical or quantum: the owner is an [OpenZeppelin smart account](https://docs.openzeppelin.com/stellar-contracts/accounts/smart-account) (stellar-accounts v0.8.0) whose weighted policy needs an ML-DSA-65 signature (CAP-87, Protocol 30) plus 2 of 3 Ed25519 signatures. Three Ed25519 keys alone are refused (`#3213`), so breaking Ed25519 is not enough. The transaction's fee payer still signs with Ed25519, but it authorizes nothing on the account.
- **You do not trust the hunter.** The contract decides; a greedy exploit reverts, a copied exploit is refused, and the bounty is paid only when your invariant fell on the decoy and nowhere else.
- **Your users keep their exit.** A freeze never blocks withdrawals.

### What it does not catch

A bug that never lowers `decoy_health` (governance capture, a frozen-funds bug, an oracle error that does not move value per share), and a bug that only shows on production state the decoy does not have. Size the bounty against what a thief could take from the whole fleet, so that claiming pays better than stealing; the keeper covers the thief who steals anyway. The bounty can be any SEP-41 token, a stablecoin included: `bounty_token` is a constructor argument, and the demo uses native XLM.

### Roadmap for adopters

- `enroll(contract)` so existing contracts that switched to the tag become full fleet members.
- One tripwire per tag with multiple tags per protocol (pools and vaults side by side).

## Try it in two minutes

No install at all: open [decoy-web.decoy-backend.workers.dev](https://decoy-web.decoy-backend.workers.dev), or `curl -s https://decoy-api.decoy-backend.workers.dev/v1/verify | jq .verified`.

### A. Against the local API

From the repo root:

```sh
docker compose up
export API=http://localhost:3700
```

The web app is on `http://localhost:3200` and the API on `http://localhost:3700`. Outputs below were captured on 2026-12-25 against the live testnet deployment.

Is it up?

```sh
curl -s $API/health
```
```json
{"status":"ok","db":"ok","deployed":true}
```

Fleet status, read from chain:

```sh
curl -s $API/v1/status | jq -c '{deployed, state: .status.state, latestLedger, identical, versions, tagHash: .tagHash[0:12], bounty: .config.bounty, registryName: .config.registryName}'
```
```json
{"deployed":true,"state":"armed","latestLedger":6430833,"identical":true,"versions":[2,2,2],"tagHash":"c93d304b7a36","bounty":"1000000000","registryName":"decoy-pool"}
```

Every pool runs the shared executable (no explorer shows `ExternalRef`, so the API decodes it):

```sh
curl -s $API/v1/fleet | jq -c '.pools[] | {index, role, version, paused, executable: .executable.type}'
```
```json
{"index":0,"role":"decoy","version":2,"paused":false,"executable":"externalRef"}
{"index":1,"role":"production","version":2,"paused":false,"executable":"externalRef"}
{"index":2,"role":"production","version":2,"paused":false,"executable":"externalRef"}
```

The live deployment is the code in this repo: the tripwire, the tag and the frozen build match the hashes this repo builds, their Wasm records a SEP-58 reproducible build from this repo's source archive ([reproduce them](contracts/README.md#deployed-hashes)), and the tag is the Registry's latest `decoy-pool`:

```sh
curl -s $API/v1/verify | jq -c '{verified, checks: [.checks[] | {id, ok}]}'
```
```json
{"verified":true,"checks":[{"id":"tripwire-source","ok":true},{"id":"pools-follow-tag","ok":true},{"id":"tag-published","ok":true},{"id":"tag-source","ok":true},{"id":"frozen-source","ok":true},{"id":"sep58-build","ok":true},{"id":"owner-multisig","ok":true}]}
```

The commitment a hunter would publish, computed by the contract's own `commitment_of`:

```sh
curl -s "$API/v1/commitment?hunter=GAQQQ4Z5AQXR6N7Q3WP52CZZAXHKM5VITOV3OJLPNH7F6GX3MSVI4O6Z&exploit=CDWZEFG5YBCVX674W6HUDFOMFP3YRENJZUBSSDJ6DLBTRFI67NGZCKZQ&salt=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
```
```json
{"tripwire":"CBGOWWSZ3M2U3ZNZPT54IT6R4GBEJS76NRH5VY4R5KZHFXAIB2AUJNHB","commitment":"b43729cdaaa27705fcba3b2f609ca3a10945967b4bb0bb772c8936d31dcc9659","committedAt":null}
```

Monitors that fired:

```sh
curl -s "$API/v1/alerts?limit=2" | jq -c '.alerts[] | {severity, monitorId, ledger}'
```
```json
{"severity":"info","monitorId":"Info.1.M.2","ledger":6430773}
{"severity":"info","monitorId":"Tamper.1.M.2","ledger":6430772}
```

The anonymous claim on the separate ZK fleet, and whether its note is spent:

```sh
curl -s $API/v1/zk | jq -c '{state: .status.state, by: .status.by, notes: .tree.nextIndex, claims: [.claims[] | {txHash: .txHash[0:8], spent}]}'
curl -s $API/v1/zk/nullifier/24ed8970e08438dcce5f07fb3ea5a5462f7b0ac057f5e541df28011a5f2b041e
```
```json
{"state":"Frozen","by":"CDZOQRGYXV3SSWECB3R4CHZNEQQ6DAXFTM2Y2ZFLIR3WTG2W3LQ476ZF","notes":3,"claims":[{"txHash":"e5dcae4a","spent":true}]}
{"nullifierHash":"24ed8970e08438dcce5f07fb3ea5a5462f7b0ac057f5e541df28011a5f2b041e","spent":true}
```

### B. No backend at all

Check every on-chain claim with public testnet RPC and no key:

```sh
bun run verify
```
```
== The claim tx: exploit, payout and freeze in one transaction
PASS  bounty paid to M address (claim_to, CAP-84)  to_muxed_id 2026
== SEP-58: the deployed Wasm records its reproducible build
PASS  tripwire meta: pinned image, --locked, source 1fded831f048  --locked --package=tripwire
PASS  decoy pool meta: pinned image, --locked, source 1fded831f048  --locked --package=pool-v2
== Fleet identity: every pool runs ExternalRef(tripwire, tag)
PASS  decoy CAQNTQHJ  ExternalRef(CBGOWWSZ, decoy-pool) -> c93d304b7a36  live until ledger 6551732
PASS  pool CDRGIWGX  ExternalRef(CBGOWWSZ, decoy-pool) -> c93d304b7a36  live until ledger 6551677
PASS  pool CD6I2L5C  ExternalRef(CBGOWWSZ, decoy-pool) -> c93d304b7a36  live until ledger 6551677
== Refusals recorded by the demo (simulation errors; failing txs cannot be submitted)
PASS  greedy exploit refused  #5 GreedyExploit
PASS  front-runner without a commit refused  #13 NoCommit
PASS  front-runner who also commits to the hunter's exploit refused  #18 NotFirstCommit
PASS  swap on a frozen pool refused  #1000 EnforcedPause
PASS  patch before the timelock refused  #8 TooEarly
== Stellar Registry gate
PASS  Registry publishes decoy-pool@0.2.2 = the hash apply_patch installed  c93d304b7a36
== Governance: the tripwire's owner is an OpenZeppelin smart account (ML-DSA-65 plus 2 of 3 Ed25519)
PASS  owner is the smart account  CA5RPXQV6SUKFUVB7VTV2XGLIVDRPAKKW7Z2O5TAT5QMPI2VJWZYVGNJ
PASS  account runs OpenZeppelin stellar-accounts v0.8.0  c514d35ea67e
PASS  default rule: 4 signers, threshold 4, policy CDBYLFLU
PASS  ML-DSA-65 signer on the rule (CAP-87), verifier CANJ3PIM  sha256(pk) 3d022e3b3b18
PASS  ML-DSA verifier runs the reviewed Wasm  041be009d865
PASS  all three Ed25519 governors, no ML-DSA refused  #3213 NotAllowed from the weighted policy (weight 3 of 4)
PASS  ML-DSA with one Ed25519 governor refused  #3213 NotAllowed from the weighted policy (weight 3 of 4)
PASS  two Ed25519 governors with an ML-DSA signature under another context refused  Error(Crypto, InvalidInput) from the ML-DSA verifier
== Breach drill: a thief skips the bounty, the public keeper freezes the fleet
PASS  frozen 4 ledgers after the drain

ALL CHECKS PASSED
```

Trimmed; run on 2026-12-25. Public testnet RPC keeps 7 days of transactions, so [`proofs/testnet.json`](proofs/testnet.json) stores the envelope, result and meta XDR of all 41 transactions and `verify` falls back to Horizon when RPC has pruned them.

Or ask the chain through the Stellar CLI plugin (simulation only, nothing is signed):

```sh
export PATH="$PWD/scripts/bin:$PATH"
stellar decoy status
```
```
tripwire  CBGOWWSZ3M2U3ZNZPT54IT6R4GBEJS76NRH5VY4R5KZHFXAIB2AUJNHB
status    "Armed"
bounty    100 (token CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC)
decoy     CAQNTQHJFCO2MSCVHN7OUB4ZHHX3FHHCKUHMLECCUXU3QMDBUIJHU2HJ
fleet     3 pools on tag "decoy-pool"
```

The plugin needs a CLI identity as the simulation source (`stellar keys use <name>`).

## The full lifecycle, one real claim

Everything below happened on testnet on 2026-12-25 and is recorded in [`proofs/testnet.json`](proofs/testnet.json).

```mermaid
sequenceDiagram
  autonumber
  participant H as Hunter
  participant T as Tripwire
  participant X as Exploit contract
  participant D as Decoy pool
  participant P as Production pools
  participant R as Stellar Registry
  H->>T: commit(hunter, sha256(hunter, exploit, salt), wasm_hash)
  H->>X: deploy exploit (one ledger later)
  H->>T: claim(hunter, exploit, salt)
  T->>D: decoy_health() snapshot
  T->>P: decoy_health() snapshot
  T->>X: run(decoy)
  X->>D: drain
  T->>D: value per share fell? yes
  T->>P: value per share unchanged? yes
  T->>T: executable_refs().set(tag, frozen_hash)
  T->>H: transfer 100 XLM
  Note over D,P: every pool now runs pool_frozen: swap and deposit refuse #1000, withdraw works
  T->>T: propose_patch(v2 hash, "0.2.2"), wait 120 s
  T->>R: fetch_hash("decoy-pool", "0.2.2")
  T->>T: apply_patch, rotate_decoy
```

1. **Deploy.** `deploy_fleet` created three pools on `ExternalRef(tripwire, "decoy-pool")` in ledger 6,430,718.
   > Real: tx [`51e8a5d6…`](https://stellar.expert/explorer/testnet/tx/51e8a5d64a50bff65925fa9608ba828597ebe984c1caba06c398adda978ccb76)
2. **A greedy exploit is refused.** An exploit that also drained a production pool reverted with `#5 GreedyExploit`.
   > Real: `demo.refusals` in [`proofs/testnet.json`](proofs/testnet.json)
3. **Commit.** The hunter committed in ledger 6,430,735.
   > Real: tx [`b2354e48…`](https://stellar.expert/explorer/testnet/tx/b2354e486df02bed7fec53574e9a96c3e1d002aec7b0f5d13e5ff01c09cbd9f5)
4. **A front-runner is refused.** A copier without a commit got `#13 NoCommit`; one who also committed to the hunter's Wasm got `#18 NotFirstCommit`.
5. **Claim.** One transaction ran the exploit, took the decoy from 1,000 / 2,000 to 0 / 0, left both production pools at 10,000 / 20,000, paid 100 XLM to the hunter's `M` address through `claim_to` (muxed id 2026, as an exchange deposit would carry), and froze the fleet: `Frozen(Claimed(GBJK3U…IBNP), 6430744)`, versions `[99, 99, 99]`.
   > Real: tx [`55f7013d…`](https://stellar.expert/explorer/testnet/tx/55f7013d14b39c36a618050e28e54618ddd7c9935027723a4a7925d846df961a), ledger 6,430,744
6. **LPs exit.** A liquidity provider withdrew from a frozen pool; a swap on it refused with `#1000`.
   > Real: tx [`d1526d00…`](https://stellar.expert/explorer/testnet/tx/d1526d00bf58de329386e909628255a1b401c357945de62f227a67d29ca263b9)
7. **Patch.** `0.2.2` was proposed, published to the Registry, and applied after the 120 s timelock. An early `apply_patch` refused with `#8 TooEarly`.
   > Real: Registry publish [`db8a55a4…`](https://stellar.expert/explorer/testnet/tx/db8a55a4d321a55c8a48fad54478fb0ec9f9c34abd21208ee996637d805723c2), apply [`ff1df778…`](https://stellar.expert/explorer/testnet/tx/ff1df778e94dcf596d93ba4d44483d14d30bbe19284dfe51ec590513b02b32c7)
8. **Re-arm.** `rotate_decoy` deployed a fresh decoy on the same tag; the fleet is Armed again on version 2.
   > Real: tx [`94ab79c6…`](https://stellar.expert/explorer/testnet/tx/94ab79c645eb924b17f695a25ad50167263edfc3254d246b1b4f5a68f62fe3d0)
9. **Thief drill.** On a separate fleet, a thief drained a production pool without claiming. The public keeper called `trip_breach` and froze the fleet 4 ledgers later. A second drill with only `bun run keeper` froze in 2.
   > Real: trip [`2c3b4ac5…`](https://stellar.expert/explorer/testnet/tx/2c3b4ac5bba7bbc5cad8b161f42f16fe7c92a166a90d6b5d9139abb33300dff9), standalone [`5ad491b2…`](https://stellar.expert/explorer/testnet/tx/5ad491b24cc2d7af6cf7be5a79e79c5d1c184fbfbd0838fc8cee989ac4fd7a63)
10. **Governance.** The deployer handed the tripwire to a 2-of-3 OpenZeppelin smart account in two steps (`transfer_ownership`, then `accept_ownership` signed by two governors). With no governor signature, or with one, `propose_patch` refused; the threshold policy returned `#3202`. Two governors proposed a patch and two others cancelled it.
   > Real: accept [`c8b3c23e…`](https://stellar.expert/explorer/testnet/tx/c8b3c23edcea5ea4cf6b37d1275b3eb5e913737e68a27d8fe82f962c863f9e79), propose [`82faa2d4…`](https://stellar.expert/explorer/testnet/tx/82faa2d4866d8d8319572542ce31c3e9ee75297e46e5ad2d76594db50a9b0ee7), cancel [`ee491ea4…`](https://stellar.expert/explorer/testnet/tx/ee491ea4eeded8e736db6c71c37a94a2acece319fa39077cba3a67c51b54025c)
11. **Quantum-safe owner.** A second OpenZeppelin account took ownership from the 2-of-3 one. Its weighted policy gives each Ed25519 governor weight 1 and the ML-DSA-65 governor weight 2, against a threshold of 4. All three Ed25519 governors together, and ML-DSA with one Ed25519 governor, were refused with `#3213`; an ML-DSA signature made under another context failed in the verifier with `Error(Crypto, InvalidInput)`. ML-DSA plus two Ed25519 governors proposed a patch and cancelled it.
   > Real: accept [`a48a7c1b…`](https://stellar.expert/explorer/testnet/tx/a48a7c1bfdf26285e39f426db468058ad08228d312798cb293d40afb0981edf3), propose [`19b13caf…`](https://stellar.expert/explorer/testnet/tx/19b13caf700e07116c32f0da545c9c43a6fc3132e6f1e5e58a00b06545a45f45), cancel [`c91c7c73…`](https://stellar.expert/explorer/testnet/tx/c91c7c732d724af829634c5d506302b07d3e2535c5e90e99ceeb4edc31ffef7d)

## Live deployment

| What | Where |
|---|---|
| Tripwire (owns the tag, holds the bounty) | [`CBGOWWSZ3M2U3ZNZPT54IT6R4GBEJS76NRH5VY4R5KZHFXAIB2AUJNHB`](https://stellar.expert/explorer/testnet/contract/CBGOWWSZ3M2U3ZNZPT54IT6R4GBEJS76NRH5VY4R5KZHFXAIB2AUJNHB) |
| Tag | `decoy-pool`, currently `pool_v2` `c93d304b…5d80` (Registry `decoy-pool@0.2.2`) |
| Decoy, pool 0 | [`CAQNTQHJFCO2MSCVHN7OUB4ZHHX3FHHCKUHMLECCUXU3QMDBUIJHU2HJ`](https://stellar.expert/explorer/testnet/contract/CAQNTQHJFCO2MSCVHN7OUB4ZHHX3FHHCKUHMLECCUXU3QMDBUIJHU2HJ) |
| Production pool 1 | [`CDRGIWGXKD2LZJC53O24U4JA4P336KEURE7XIUM2PAYYZSYIOFZLBANX`](https://stellar.expert/explorer/testnet/contract/CDRGIWGXKD2LZJC53O24U4JA4P336KEURE7XIUM2PAYYZSYIOFZLBANX) |
| Production pool 2 | [`CD6I2L5CH7GUHW3VQV64GXTO3RNXC5LH6HJZINOVEM3FYUY37XW24KDD`](https://stellar.expert/explorer/testnet/contract/CD6I2L5CH7GUHW3VQV64GXTO3RNXC5LH6HJZINOVEM3FYUY37XW24KDD) |
| Previous decoy (claimed) | [`CB6RK23LRFB23RSH6NLQR63K72PD2V54FLFNXOPJOVWJ5YFPIS4FMRY2`](https://stellar.expert/explorer/testnet/contract/CB6RK23LRFB23RSH6NLQR63K72PD2V54FLFNXOPJOVWJ5YFPIS4FMRY2) |
| Stellar Registry (testnet subregistry) | [`CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S`](https://stellar.expert/explorer/testnet/contract/CDBL7MNO7UI5OAAIC67UIWKQ4P3S6RVQSFCQXUHUW6TOFCXSYRPNHY4S) |
| Bounty token (native XLM SAC) | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| Reference exploit used by the demo | [`CDWZEFG5YBCVX674W6HUDFOMFP3YRENJZUBSSDJ6DLBTRFI67NGZCKZQ`](https://stellar.expert/explorer/testnet/contract/CDWZEFG5YBCVX674W6HUDFOMFP3YRENJZUBSSDJ6DLBTRFI67NGZCKZQ) |
| Owner: OpenZeppelin smart account, ML-DSA-65 plus 2 of 3 Ed25519 | [`CA5RPXQV6SUKFUVB7VTV2XGLIVDRPAKKW7Z2O5TAT5QMPI2VJWZYVGNJ`](https://stellar.expert/explorer/testnet/contract/CA5RPXQV6SUKFUVB7VTV2XGLIVDRPAKKW7Z2O5TAT5QMPI2VJWZYVGNJ) (stellar-accounts v0.8.0 `c514d35e…`, weighted policy `CDBYLFLUNPAYGE3AHZSMB4TFWECFCCHX6CJFMFO6HRPKK2W5PFU2LCKE`, ML-DSA verifier `CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43`) |
| Previous owner (2 of 3 Ed25519, retired) | `CBVN5F5P2UJRDKYQPD4XFLWEXTS6CWAMALOBV34FTOVVJ72NWTUHI4PF` |
| Deployer (former owner, now powerless over the fleet) | `GACWTGJYXWMQ243ZKKOBWCKPZ427WCLMI2NJ563S7NSMBPLUF5VYBRVO` |
| Breach-drill fleet (separate, frozen) | tripwire `CDWENXJZ75DWS57MY7GTLP5BSZKRDENJFVYMSUM5YV6UZJICH254DVE2` |
| Wasm hashes | `tripwire` `967c0114…dc59`, `pool_v1` `5d7e6e3c…f6e5`, `pool_v2` `c93d304b…5d80`, `pool_frozen` `e9645af7…d886` |
| Web | [decoy-web.decoy-backend.workers.dev](https://decoy-web.decoy-backend.workers.dev) (Cloudflare Workers) |
| API | [decoy-api.decoy-backend.workers.dev/v1/verify](https://decoy-api.decoy-backend.workers.dev/v1/verify) (Cloudflare Workers with Cron Triggers, Neon Postgres through Hyperdrive; `docker compose up` runs both locally too) |
| ZK anonymous claim (separate throwaway fleet) | `claim_anon` [`e5dcae4a…`](https://stellar.expert/explorer/testnet/tx/e5dcae4a3542efd81cb72bd2a08df8701085a268a0703b5d4c241a8548229a78): a Noir UltraHonk zero-knowledge proof verified on chain, then the unchanged tripwire ran the exploit, froze the fleet as `Frozen(Claimed(claimer))` and paid 100 XLM to a new account; a relayer paid the fee, 117.8M of 400M instructions. Claimer `CDZOQRGYXV3SSWECB3R4CHZNEQQ6DAXFTM2Y2ZFLIR3WTG2W3LQ476ZF` (security-reviewed Wasm `a9c53143…`), tripwire `CDJAZSFATL3YGUR6U7ETOZGLLLHULL5MZ75U3MPEYRHVLAR5MDV33R66`. Design, review, costs and limits: [docs/zk-anonymous-claims.md](docs/zk-anonymous-claims.md) |
| ZK anonymous claim from the browser | At [/zk/claim](https://decoy-web.decoy-backend.workers.dev/zk/claim) the hunter made the note and the zero-knowledge proof in the page (bb.js, 871 ms) and signed only the commit [`4fc9a68b…`](https://stellar.expert/explorer/testnet/tx/4fc9a68bbd746f0ad1c4bdbf66dc43c08c624dafdb35c13107821ad03590257f) in Albedo; the relayer API sent announce, upload, deploy and `claim_anon` [`bf1c733b…`](https://stellar.expert/explorer/testnet/tx/bf1c733bd05e51ee94bc84d92d4675ad90eb36779c80a6c938db338ff0fa6aaf), which froze the fleet and paid 100 XLM to an account made in the browser. Recorded in [`proofs/zk-web.json`](proofs/zk-web.json), checked by `bun run verify` |
| `bun run zk:rehearsal`, `bun run zk:claim`, `stellar decoy zk` | Deploy a separate ZK fleet, claim it anonymously, read its state; `bun run verify` checks [`proofs/zk.json`](proofs/zk.json). The backend serves it at `GET /v1/zk` and `GET /v1/zk/nullifier/<hash>`, and the website at `/zk`. Tests: `bun run test:zk` (needs nargo 1.0.0 for the circuit; see the doc) |
| Rehearsal web and API | [decoy-rehearsal-web.decoy-backend.workers.dev](https://decoy-rehearsal-web.decoy-backend.workers.dev) and its API, pointed at a throwaway `bun run rehearsal` fleet so a live claim never touches the fleet in the proofs. Current fleet: tripwire `CBER2DBYLRTM4ZTT5IQGGRJYDKDQ4BHT6M64PWFHKQFAAWHVWVELQYRJ`, Armed on the vulnerable `pool_v1`, with a funded reference exploit `CAZYIWJFIN2STC6G5WJDXZSZDXUTXTOJORIZUUKYKKITOSH6P3R7L7TX`: commit and claim it from `/hunt` with any testnet wallet; the first successful claim pays 100 testnet XLM and freezes it. The previous fleet (`CAQMSWUTQQFMYFF4GVN3UNY3G2N67RQSLRAT5IVPT5W4RS5SG43VN665`) was frozen by the browser claim below |

## Live evidence

| Claim | Evidence |
|---|---|
| The fleet shares one executable | `verify`: 3 of 3 pools resolve `ExternalRef(CBGOWWSZ, decoy-pool)` to `c93d304b7a36`, 2026-12-25 |
| A claim pays and freezes in one transaction | tx `55f7013d…`: status `Frozen(Claimed(GBJK3U…IBNP), 6389398)`, versions `[99, 99, 99]`, decoy reserves 0 / 0, production unchanged |
| Every refusal the contracts promise was observed | `verify`: `#5`, `#13`, `#18`, `#1000`, `#8`, each as a simulation error from testnet |
| The patch the fleet runs is the one the Registry lists | `verify`: `decoy-pool@0.2.2` = `c93d304b7a36` = the hash `apply_patch` installed |
| The keeper freezes a thief's drain | drill fleet frozen 4 ledgers after the drain (keeper interval 15 s); standalone keeper drill froze in 2 |
| The web flow works with a real wallet | 2026-12-27 with Albedo on the deployed rehearsal site: `commit` tx `bd4dd406…`, then `claim` tx `040457b6…` ran the exploit, paid 100 XLM and froze the rehearsal fleet in one transaction. 2026-12-26 on the live site: `bump` tx `c2d4a97f…` on the main tripwire. Each can be opened by hash in [Stellar Lab's transaction dashboard](https://lab.stellar.org/transaction/dashboard) |

## The stack

| Layer | What | Version |
|---|---|---|
| Contracts | Rust, `soroban-sdk` | 30.0.0, protocol 30 |
| CLI | Stellar CLI | 30.1.0 |
| Runtime | Bun | 1.4.4 |
| API | Fastify, `@fastify/helmet`, `@fastify/cors`, `@fastify/rate-limit` (Docker, Netlify); the same handlers behind a fetch router on Cloudflare Workers, where Fastify cannot run | 5.12.10, 13.2.1, 11.4.3, 11.3.1 |
| Hosting | Cloudflare Workers (web, API, Cron Triggers), Hyperdrive, Neon Postgres; `bun run deploy:cf` in `web/` and `backend/` | Wrangler 4.177.0 |
| Database | PostgreSQL, Prisma with `@prisma/adapter-pg` | 16, 7.10.1 |
| Stellar JS | `@stellar/stellar-sdk` | 17.5.0 |
| Web | TanStack Start, Router, Query | 1.168.61, 1.170.42, 5.108 |
| UI | React, Tailwind CSS, GSAP, Lenis, Vite | 19, 4, 3, 1, 7.3.8 |
| Wallets | Stellar Wallets Kit (Albedo, xBull, MetaMask, GhostSig and more) | 3.0.0-beta.1 |
| Art | Airbrush objects generated with Higgsfield (images only) | |

## How Stellar is used

### CAP-85 shared executables (protocol 28)

- *What it does.* The tripwire owns the tag `decoy-pool` and creates every pool with `ContractExecutable::ExternalRef(ContractExecutableRef { owner: tripwire, tag })`. One `env.executable_refs().set(&tag, &hash)` changes the code of every pool at once.
- *Why it is non-obvious.* Decoy uses the tag in both directions: upgrade (patch) and stop (freeze). Freezing must be the last step that touches pools, so a frozen build never runs half a claim. Explorers do not show `ExternalRef`, so the backend and `verify` decode the instance entry and tag hash themselves.
- *Key files.* [`deploy_fleet`](contracts/tripwire/src/lib.rs#L458), [`ExternalRef`](contracts/tripwire/src/lib.rs#L397), [`freeze`](contracts/tripwire/src/lib.rs#L349), [`identical`](contracts/tripwire/src/lib.rs#L366), [`rotate_decoy`](contracts/tripwire/src/lib.rs#L499).

### Commit and reveal claim

- *What it does.* `commit` stores `sha256(hunter, exploit, salt)` in temporary storage and records the first hunter for the exploit's Wasm hash. `claim` requires the hunter's signature, a commit at least one ledger old, and that the exploit's executable is a Wasm whose hash this hunter committed first.
- *Why it is non-obvious.* The exploit runs inside the claim, so the host's re-entry ban means it cannot call back into the tripwire. A greedy exploit that also touches production reverts the whole transaction, including its own gains.
- *Key files.* [`commitment`](contracts/tripwire/src/lib.rs#L377), [`commit`](contracts/tripwire/src/lib.rs#L542), [`claim`](contracts/tripwire/src/lib.rs#L566), tests in [`contracts/tests/src/claim.rs`](contracts/tests/src/claim.rs#L7).

### Value per share without floats

- *What it does.* Each pool exposes `decoy_health() -> (U256, U256)`, value per share as a fraction. The tripwire compares fractions by cross-multiplying in `U256`.
- *Why it is non-obvious.* An empty pool could fake a fall by exiting and re-entering at another ratio. The first deposit locks `MIN_LIQUIDITY = 1000` shares that nobody holds, so a fall always means value left the pool (AI security review H-1).
- *Key files.* [`fell`](contracts/pool-core/src/lib.rs#L279), [`MIN_LIQUIDITY`](contracts/pool-core/src/lib.rs#L52), [`EnforcedPause = 1000`](contracts/pool-core/src/lib.rs#L30).

### Stellar Registry gate and timelock

- *What it does.* `propose_patch(hash, version)` queues a patch for `patch_delay_secs`. `apply_patch` reads the Registry's `fetch_hash(name, version)` and refuses unless it equals the proposed hash, and refuses on an armed fleet if any pool already fell.
- *Key files.* [`published_hash`](contracts/tripwire/src/lib.rs#L386), [`propose_patch`](contracts/tripwire/src/lib.rs#L598), [`apply_patch`](contracts/tripwire/src/lib.rs#L638).

### State archival

- *What it does.* `bump` extends the tripwire instance, the tag entry, the live and frozen code, and every pool. The backend keepalive worker calls it every 6 hours, or early when any entry has under a day left.
- *Why it is non-obvious.* Testnet rent was spiked in December 2026 (live state above its target), so extending to the maximum TTL would prepay months of rent. Decoy extends only when under a day is left, to 7 days.
- *Key files.* [`bump`](contracts/tripwire/src/lib.rs#L726), [`ttl_window`](contracts/tripwire/src/lib.rs#L303), [`keepalive.ts`](backend/src/workers/keepalive.ts#L24).

### RPC, events and fees

- *What it does.* The events worker indexes tripwire and pool events with `getEvents` and pages until the cursor reaches the latest ledger. Writes go through simulation, then signing.
- *Why it is non-obvious.* Testnet `getEvents` scans at most 10,000 ledgers per call, so an empty page does not mean caught up; the indexer reads the ledger from the cursor's TOID. When rent pushes a fee above `uint32`, the SDK's builder throws; [`signAssembled`](backend/src/lib/stellar/soroban.ts#L85) builds the inner transaction with the real resource fee and wraps it in a fee bump, as the Stellar CLI does.
- *Key files.* [`cursorLedger`](backend/src/workers/events.ts#L33), [`signAssembled`](backend/src/lib/stellar/soroban.ts#L85).

### Wallets and the CLI

- *What it does.* The web uses Stellar Wallets Kit and simulates every write before asking for a signature. The `stellar decoy` plugin is found by the Stellar CLI on `PATH` and signs only through `stellar contract invoke`, so keys never touch the script.
- *Key files.* [`KitBridge.tsx`](web/src/components/wallet/KitBridge.tsx), [`stellar-decoy.ts`](scripts/bin/stellar-decoy.ts).

## Repo layout

| Path | What |
|---|---|
| [`contracts/`](contracts/README.md) | Tripwire, pools (v1 with the planted bug, v2 patched, frozen), demo exploits, tests. See [contracts/README.md](contracts/README.md) |
| [`backend/`](backend/README.md) | API, keeper, events indexer, keepalive, alerts. See [backend/README.md](backend/README.md) |
| [`web/`](web/README.md) | TanStack Start app. See [web/README.md](web/README.md) |
| [`scripts/`](scripts/README.md) | Deploy, demo, patch, verify, keeper and the `stellar decoy` plugin. See [scripts/README.md](scripts/README.md) |
| [`zk/`](docs/zk-anonymous-claims.md) | Noir circuit for anonymous claims and the claimer contract that verifies it on chain. See [docs/zk-anonymous-claims.md](docs/zk-anonymous-claims.md) |
| [`proofs/testnet.json`](proofs/testnet.json) | Every testnet transaction with envelope, result and meta XDR. [`proofs/zk.json`](proofs/zk.json) holds the ZK fleet's |
| [`docs/screenshots/`](docs/screenshots) | README screenshots of the current build |
| [`docker-compose.yml`](docker-compose.yml) | Postgres, API and web, one command |

## Run locally

### One command

```sh
docker compose up
```

Postgres, the API on `http://localhost:3700` and the web app on `http://localhost:3200` come up against the deployment in [`proofs/testnet.json`](proofs/testnet.json). No key is needed. The keeper uses an ephemeral friendbot-funded key unless `KEEPER_SECRET` is set. After changing code, rebuild with `docker compose build`.

### Manual

Requirements: Bun 1.4.4, Docker, Rust with the `wasm32v1-none` target and Stellar CLI 30 (contracts only).

```sh
# API
docker compose up -d db
cd backend && cp .env.example .env && bun install && bun run db:generate && bun run db:migrate && bun run dev

# Web, in another shell
cd web && cp .env.example .env && bun install && bun run dev
```

### Checks

```sh
bun run test       # contracts (49), ZK claimer (25) and circuit (12), scripts (29), backend (474), web (86)
bun run verify     # every on-chain claim, public RPC only
bun run test:e2e   # real Chromium against a running stack or the live site, not part of `bun run test` ([web/README.md](web/README.md#end-to-end-tests))
bun run reproduce  # SEP-58: rebuild in the pinned image, compare with the deployed hashes
```

675 pass, 0 fail on 2026-12-28. The first run also compiles the `zkwit` witness tool in an optimized profile, which takes several minutes.

### Redeploying (optional)

`bun run demo` builds the contracts, deploys a fresh fleet, runs the whole claim and patch story and rewrites `proofs/testnet.json`. On testnet in December 2026 a first Wasm upload cost thousands of XLM in rent, so this needs several friendbot-funded accounts; judges do not need it, since `verify` checks the existing deployment.

## If something is down

| Symptom | Cause | What to do |
|---|---|---|
| The web shows "live from RPC (backend offline)" | The API is unreachable | Nothing: status and fleet are read straight from Soroban RPC, proofs from the bundled copy |
| `verify` reports a transaction not found on RPC | Public RPC keeps 7 days | It falls back to Horizon and then to the stored XDR in `proofs/testnet.json` |
| Keeper logs a low balance | Testnet rent spiked the fee | On testnet the keeper tops itself up from friendbot |
| `stellar decoy` says "no identity" | The CLI has no default key | `stellar keys use <name>`; reads only simulate |
| The web says "Switch your wallet to testnet." | The wallet is on another network | Switch the wallet to testnet |

## Architecture

```mermaid
flowchart LR
  subgraph CHAIN[Stellar testnet]
    TW[Tripwire] ==>|owns tag decoy-pool| TAG[(CAP-85 tag)]
    TAG ==> P0[Decoy pool]
    TAG ==> P1[Production pool 1]
    TAG ==> P2[Production pool 2]
    TW ==>|fetch_hash| REG[Stellar Registry]
    ZKC[ZK claimer: UltraHonk verifier, Poseidon2 note tree] ==>|claim_to| ZTW[Tripwire of the ZK fleet]
  end
  subgraph BE[Backend: Bun, Fastify, Prisma]
    KEEP[Keeper: poke, trip_breach] ==> TW
    LIVE[Keepalive: bump] ==> TW
    IDX[Events indexer, ZK claimer events] ==> DB[(Postgres)]
    ALERT[Alert rules] ==> DB
    API[REST /v1]
  end
  CHAIN ==>|getEvents, simulate| BE
  WEB[Web: TanStack Start] ==> API
  WEB -.->|fallback reads| CHAIN
  WALLET[Wallet] ==>|signs| CHAIN
  CLI[stellar decoy plugin] ==> CHAIN
  RELAY[Relayer: zk:claim] ==>|claim_anon with proof| ZKC
```

The keeper checks every pool's value per share against its checkpoint every 5 minutes; a fall trips the breach before anything else, otherwise it pokes pools whose value rose. The events indexer runs every 10 seconds. Those are the Docker intervals; on Cloudflare Workers, Cron Triggers run the keeper every 15 minutes and the indexer every 5. Alerts are stored, logged and optionally sent to a webhook signed with HMAC-SHA256.

## Claims and how to check them

| # | Claim | Check command | Result (2026-12-25) |
|---|---|---|---|
| 1 | Every on-chain claim in this README holds | `bun run verify` | `ALL CHECKS PASSED` |
| 2 | All pools share one executable | `curl -s $API/v1/fleet \| jq -c '.pools[].executable.type'` | `"externalRef"` three times |
| 3 | The fleet is armed and identical | `curl -s $API/v1/status \| jq -c '{state: .status.state, identical}'` | `{"state":"armed","identical":true}` |
| 4 | The claim paid and froze in one transaction | open tx [`55f7013d…`](https://stellar.expert/explorer/testnet/tx/55f7013d14b39c36a618050e28e54618ddd7c9935027723a4a7925d846df961a) | one `invoke_host_function`, successful |
| 5 | Tests pass | `bun run test` | 49 contract, 37 ZK, 29 scripts, 474 backend, 86 web |
| 6 | The CLI plugin reads the fleet | `stellar decoy status` | `status "Armed"`, `fleet 3 pools on tag "decoy-pool"` |
| 7 | The reference exploit builds | `stellar decoy scaffold my-exploit && cd my-exploit && stellar contract build` | 3,169 byte Wasm |
| 8 | The live code is this repo's build and the Registry's latest | `curl -s $API/v1/verify \| jq .verified` | `true` |
| 9 | The deployed Wasm rebuilds from this source (SEP-58, any host with Docker) | `bun run reproduce` | `ok` for tripwire, pool_v1, pool_v2, pool_frozen |
| 10 | SDF's verifier agrees, reading only the chain | `stellar contract verify --id CBGOWWSZ3M2U3ZNZPT54IT6R4GBEJS76NRH5VY4R5KZHFXAIB2AUJNHB --network testnet --source-uri proofs/source/decoy-contracts-1fded831f048.tar.gz` | `Verified: 21377 bytes, sha256=967c0114…`; the same with `--wasm-hash` for the live pool code `c93d304b…` (9,591 bytes) and the frozen build `e9645af7…` (7,592 bytes) |
| 11 | The bounty can go straight to an exchange deposit address | `bun run verify` | `bounty paid to M address (claim_to, CAP-84)  to_muxed_id 2026` |
| 12 | No single key, and no Ed25519 quorum, can patch the fleet | `curl -s $API/v1/verify \| jq -c '.checks[] \| select(.id=="owner-multisig") \| .ok'` | `true` (ML-DSA-65 plus 2 of 3 Ed25519; three Ed25519 alone get `#3213`) |

## What it costs

| Item | Cost | Basis |
|---|---|---|
| `claim` (run exploit, pay, freeze the fleet) | 66,698 stroops (0.0067 XLM) | Horizon `fee_charged`, tx `55f7013d…` |
| `commit` | 18,480 stroops | tx `748862db…` |
| `apply_patch` | 11,489 stroops | tx `19115617…` |
| `trip_breach` | 41,863 stroops | tx `2c3b4ac5…` |
| `bump` | 3,252 stroops | tx `6bf051b9…` |
| `deploy_fleet` (three pools) | 667,622 stroops | tx `f3bbef13…` |
| First upload of an 8.5 KB Wasm | about 3,171 XLM | measured 2026-12-22, testnet rent spike with live state at 7.22 GB against a 7 GB target |
| Running the backend | One small container plus Postgres | keeper every 5 min, indexer every 10 s, keepalive every 6 h |

## What is real and what is not

| Part | Status |
|---|---|
| Contracts and transactions | Real, on Stellar **testnet**. Not deployed to mainnet. |
| Pools | A minimal constant-product AMM written for this project, not an existing protocol. `pool_v1` has a planted bug so the demo exploit has something to break. |
| The exploit | The reference exploit in [`contracts/exploit-demo`](contracts/exploit-demo/src/lib.rs#L44) breaks the planted bug. |
| Stellar Registry | A real testnet subregistry, unverified and upgradeable by one key. |
| Owner | An OpenZeppelin smart account needing ML-DSA-65 plus 2 of 3 Ed25519. All four testnet keys are held by one person for the demo; production would give each to a different holder. The ML-DSA verifier is [Manatee Wallet's](https://github.com/lightsail-network/manatee-wallet/tree/main/contracts/mldsa-verifier) (MIT, unaudited, reviewed here: stateless, no admin, Wasm `041be009…`). |
| Front-running | Copying a deployed exploit or its Wasm is refused. A copier who rewrites the Wasm bytes and wins the apply order inside one ledger can still race. |
| Security review | An AI security review during the hackathon, not a third-party audit. |
| ZK anonymous claims | Built and claimed on a separate testnet fleet, not on the main fleet. The Noir verifier's ZK mode is beta (its audit covers version 0.1), the circuit and claimer had an internal review but no third-party audit, and the testnet run shows the mechanics, not real unlinkability: one operator played every role and the anonymity set was three leaves. Browser proving and a relayer service are not built. |
| Web and API | Hosted on Cloudflare Workers' free plan, against this testnet deployment; also run locally with `docker compose up`. |
| Demo video | [youtu.be/zpvUt5WAQ5I](https://youtu.be/zpvUt5WAQ5I) (3:00), recorded 2026-12-27 and 2026-12-28 on the deployed sites, with the Albedo signatures, the anonymous ZK claim made in the browser, and each transaction shown in Stellar Lab. |

## Security

### Reporting a vulnerability

Decoy runs on testnet only, holds no real funds and has no third-party audit.

- **A bug in the pool code** (`pool-core`, `pool-v1`, `pool-v2`): prove it on chain. Commit, then `claim` against the decoy, as in [the full lifecycle](#the-full-lifecycle-one-real-claim). The tripwire pays and freezes the fleet in the same transaction. Simulate before you send.
- **Anything else** (the tripwire, the frozen build, the backend, the web app, the scripts, or a way to take the bounty without a real exploit): use **Report a vulnerability** on this repo's Security tab. Do not open a public issue. Include the file and line, what an attacker gains, and a failing `cargo test` or `bun test`, or a simulation result. You never need to break the live fleet to report.

Fixes ship the way every patch does: a new Registry version, then `propose_patch` and `apply_patch` behind the timelock. Good-faith research that stays on testnet and keeps details private until the fix is applied is welcome.

### Keys

- No keys are in the repository. `.env*` files are ignored except examples. Testnet deploy keys live in the git-ignored `.decoy-keys.json`.
- The keeper key has no privileges: `poke`, `trip_breach` and `bump` are permissionless. On testnet an ephemeral friendbot key is used when `KEEPER_SECRET` is empty.
- The web never sees a key. Wallets sign; every write is simulated first.

### Threat model

The threat model follows the SDF STRIDE template. Highlights:

| Threat | Mitigation |
|---|---|
| Front-runner copies a pending claim | Commit and reveal, first hunter per Wasm hash, one-ledger reveal delay, hunter signature |
| Exploit that also drains production | `#5 GreedyExploit` reverts the whole claim |
| Fake breach on an empty pool | `MIN_LIQUIDITY` locked shares; zero-share pools are skipped by `poke` |
| Owner pushes a malicious patch | Timelock plus Registry hash check; re-checkpointing refuses if a pool already fell |
| Thief drains without claiming | Permissionless `trip_breach`, run by the keeper |
| Archived state bricks the fleet | Permissionless `bump`, keepalive worker, TTL monitors |
| XSS and framing in the web app | CSP with script sources limited to the site, HSTS, `X-Frame-Options: DENY`, `nosniff` ([vite.config.ts](web/vite.config.ts)) |
| API abuse | Helmet, CORS allowlist, per-IP rate limit, no stack traces to clients |
| Hunter identity linked to the bounty | Optional ZK claim: the proof shows membership in the note tree without saying which note, a relayer pays the fee, and the payout goes to a fresh address bound in the proof ([limits](docs/zk-anonymous-claims.md#limitations)) |
| Relayer or copier redirects an anonymous payout | The recipient is a public input of the proof; a different argument fails with 305, rewritten inputs with 309 |
| Anonymous claim replayed | Nullifier set: a second claim with the same note fails with 308 |
| Claimer deployed with a verification key that accepts anything | The key is compiled into the claimer, so its Wasm hash pins the circuit; `bun run verify` checks the hash |

### Reviews

An AI security review found 2 High, 2 Medium, 1 Low and several informational findings; the Highs and the Low are fixed and the Mediums fixed or mitigated, each with a regression test. `bun audit --prod` in `web/` reports no critical advisories in shipped dependencies as of 2026-12-24. A second review covered the ZK claimer and circuit: 1 High and 1 Medium fixed with regression tests, the rest documented ([details](docs/zk-anonymous-claims.md#security-review)). There is no third-party audit.

## Hackathon

### Submission

| | |
|---|---|
| Hackathon | [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail), "The 2026 Year in Review Hackathon" |
| Organizer | Stellar Development Foundation, on DoraHacks |
| Format | Virtual, open theme, single track |
| Deadline | 2026-12-29 20:00 UTC |
| Results | Expected mid-January 2027 |
| Network | Stellar testnet, protocol 30 |

### What the rules require

| Requirement | Where |
|---|---|
| Open-source repo with what it does, who it is for, how to run it | This README: [The solution](#the-solution), [What each party gets](#what-each-party-gets), [Run locally](#run-locally) |
| Runs on Stellar, with contract IDs or tx hashes | [Live deployment](#live-deployment), [`proofs/testnet.json`](proofs/testnet.json) |
| Setup steps, env vars without secrets, one command | [Run locally](#run-locally), [`backend/.env.example`](backend/.env.example), [`web/.env.example`](web/.env.example) |
| Say what is unfinished or mocked | [What is real and what is not](#what-is-real-and-what-is-not) |

### Judging criteria

| Criterion | How Decoy meets it |
|---|---|
| Working product (30) | One command runs the API and web against a live testnet deployment; `bun run verify` checks every on-chain claim with no key; 675 tests pass. |
| Innovation (25) | The CAP-85 tag is used as a kill switch: the transaction that proves an exploit also pays for it and stops every copy of the code. Commit and reveal stops copied claims. Fleet upgrades alone are not new in this hackathon; Decoy builds on them. |
| Market fit (25) | For Soroban protocols that run many copies of one contract (pools, vaults, smart accounts) and for whitehats who want payment without negotiation. Hunters get a CLI plugin and a browser flow. |
| Code quality (20) | 49 contract tests, 37 ZK tests (claimer and circuit), 29 scripts tests (ZK hunter tooling), 474 backend tests, 86 web tests, clippy with warnings denied, and a STRIDE threat model (see [Security](#security)). |

### 2026 features used

| Feature | Where |
|---|---|
| P28 shared executables (CAP-85) | The fleet, the freeze and the patch |
| Stellar Registry | The patch gate |
| SEP-58 reproducible builds and the SDF `contract verify` plugin | Every deployed Wasm; `bun run build:release`, `bun run reproduce` |
| OpenZeppelin smart accounts (stellar-accounts v0.8.0, Smart Account Kit) | The tripwire's owner; `bun run govern`, `bun run govern:pq` |
| ML-DSA post-quantum signatures (CAP-87, Protocol 30) | The owner's quorum requires an ML-DSA-65 signer |
| Muxed addresses (CAP-84, Protocol 30) | `claim_to` pays the bounty to any G, M, C or W address; the demo claim paid an `M` address |
| BN254 and Poseidon2 host functions (CAP-74, CAP-75, CAP-80) | The ZK claimer verifies a Noir UltraHonk proof with Nethermind's `ultrahonk_soroban_verifier` and keeps a Poseidon2 Merkle tree of hunter notes ([docs/zk-anonymous-claims.md](docs/zk-anonymous-claims.md)) |
| Stellar CLI plugins | `stellar decoy` |
| Albedo, xBull, MetaMask and more | Stellar Wallets Kit in the web |
| Protocol 30 | soroban-sdk 30.0.0, CLI 30.1.0 |

## Screenshots

Captured 2026-12-24 from the local build at 1440 px with reduced motion, so each card shows its resting frame.

Home: the hero and the claim flow cards:

![Home](docs/screenshots/home.png)

![Claim flow cards](docs/screenshots/home-cards.png)

The fleet, live: tripwire state, pools, the shared executable per pool, keeper actions:

![Fleet](docs/screenshots/fleet.png)

Hunt: three steps, plugin commands, error codes and the browser hunt flow:

![Hunt](docs/screenshots/hunt.png)

Timeline and proofs: the claim transaction step by step, and every transaction on record:

![Timeline](docs/screenshots/timeline.png)

![Proofs](docs/screenshots/proofs.png)

Anonymous claim from the browser, captured 2026-12-28 on the deployed site during the recorded run: the proof made in the page, the claim result, the same transaction in Stellar Lab, and the run on `/proofs`:

![Proof made in the browser](docs/screenshots/zk-claim-proved.jpg)

![Claim result](docs/screenshots/zk-claim-result.jpg)

![anon_claimed in Stellar Lab](docs/screenshots/zk-lab-anon-claimed.jpg)

![The browser claim on /proofs](docs/screenshots/proofs-zk-web.jpg)

## Disclaimers

Decoy runs on Stellar testnet. The pools are a demonstration AMM, the bounty is testnet XLM, and nothing here is financial advice or an offer of a real bounty. Decoy is not affiliated with the Stellar Development Foundation.

## License

[Apache-2.0](LICENSE).