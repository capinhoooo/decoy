<div align="center">

<img src="public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy web

**The fleet, the hunt and every proof, live from Stellar testnet, with a wallet flow that simulates before it signs.**

TanStack Start with React 19, Tailwind 4, GSAP and Lenis. It reads the backend API and falls back to Soroban RPC when the API is down. Writes go through Stellar Wallets Kit and are always simulated first.

![framework](https://img.shields.io/badge/TanStack%20Start-1.168.61-0B2A3D)
![react](https://img.shields.io/badge/React-19-1E7EA0)
![tests](https://img.shields.io/badge/tests-18%20passing-4DB6D6)
![csp](https://img.shields.io/badge/CSP-on-4DB6D6)

[Root README](../README.md) · [Screenshots](../README.md#screenshots)

</div>

## Contents

- [Pages](#pages)
- [Wallet actions](#wallet-actions)
- [Data and fallback](#data-and-fallback)
- [Cards and motion](#cards-and-motion)
- [Run](#run)
- [Tests and checks](#tests-and-checks)
- [Security](#security)
- [Layout](#layout)

## Pages

| Route | What | Source |
|---|---|---|
| `/` | Hero reel, the claim flow, the hunter kit, the safeguards, proof tiles | [`routes/index.tsx`](src/routes/index.tsx) |
| `/fleet` | Tripwire state, each pool with its `ExternalRef(owner, tag)`, value per share against checkpoint, TTLs, keeper actions | [`routes/fleet.tsx`](src/routes/fleet.tsx) |
| `/hunt` | Three steps, plugin commands, the hunter interface, every claim error with its fix, the browser hunt and the commitment calculator | [`routes/hunt.tsx`](src/routes/hunt.tsx) |
| `/timeline` | The claim transaction told in three steps, live monitors, recent on-chain activity and the full lifecycle | [`routes/timeline.tsx`](src/routes/timeline.tsx) |
| `/lp` | What liquidity providers keep when the fleet freezes, and the testnet proof | [`routes/lp.tsx`](src/routes/lp.tsx) |
| `/proofs` | Contracts, Wasm hashes, the Registry gate, drills, `bun run verify`, every transaction | [`routes/proofs.tsx`](src/routes/proofs.tsx) |

## Wallet actions

| Action | Where | What happens |
|---|---|---|
| Connect | `/fleet`, `/hunt` | Stellar Wallets Kit picker (Albedo, xBull, MetaMask and more); a wrong network shows "Switch your wallet to testnet." |
| Poke, Trip breach, Bump TTLs | `/fleet` | Each button explains why it is disabled; enabled calls are simulated, then signed and sent |
| Commit | `/hunt` | Reads the exploit's Wasm hash from chain, computes the commitment with a random salt, saves the salt in `localStorage` under `decoy:` |
| Claim | `/hunt` | Simulated first. A refusal is decoded to its name and fix (for example `#4 NotBreached`) and nothing is sent |
| Commitment calculator | `/hunt` | Validates strkey checksums and the salt, then asks the tripwire's own `commitment_of` |

Tested on testnet on 2026-12-24 with Albedo: `bump` and `commit` confirmed on chain, a claim refused in simulation, the calculator matched the on-chain commitment.

## Data and fallback

[`lib/api.ts`](src/lib/api.ts) reads `/v1/*`. If the API is unreachable, status and fleet are read straight from Soroban RPC ([`lib/rpc.ts`](src/lib/rpc.ts)) and the page shows "live from RPC (backend offline)"; proofs come from the bundled copy in `src/data/proofs.slim.json`, made by [`scripts/slim-proofs.ts`](scripts/slim-proofs.ts) from `../proofs/testnet.json` without XDR. TanStack Query keeps reads fresh.

