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
- [The stellar decoy plugin](#the-stellar-decoy-plugin)
- [Standalone keeper](#standalone-keeper)
- [Redeploying](#redeploying)

## Commands

Run from the repo root.

| Command | What | Source |
|---|---|---|
| `bun run verify` | Checks every on-chain claim with public RPC, then Horizon, then the stored XDR. No key | [`src/verify.ts`](src/verify.ts) |
| `bun run keeper` | Watches the fleet and calls `trip_breach` or `poke`; permissionless | [`src/keeper.ts`](src/keeper.ts) |
| `bun run keepalive` | One `bump` of the tag, code and every pool | [`src/keepalive.ts`](src/keepalive.ts) |
| `bun run deploy` | Uploads the Wasm, deploys the tripwire and the fleet, funds the bounty, seeds and pokes the pools | [`src/deploy.ts`](src/deploy.ts) |
| `bun run demo` | Builds, deploys, then plays the story: greedy exploit refused, front-runner refused, claim pays and freezes, LP withdraws, early and unpublished patches refused, then patch | [`src/demo.ts`](src/demo.ts), [`src/patch.ts`](src/patch.ts) |
| `bun run patch` | Publishes `pool-v2` in the Registry, waits out the timelock, applies, rotates a fresh decoy, refunds the bounty, re-arms | [`src/patch.ts`](src/patch.ts) |

## verify

Public testnet RPC keeps about 7 days of transactions, so `verify` reads each transaction from RPC, then from Horizon (full history), and checks it against the envelope stored in `proofs/testnet.json`. It then reads live state: every pool's instance entry and its `ExternalRef(tripwire, tag)`, the tag hash history, the Registry entry, the frozen build's behaviour and TTLs. Output on 2026-12-24 ended with `ALL CHECKS PASSED`; a trimmed run is in the [root README](../README.md#b-no-backend-at-all).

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
