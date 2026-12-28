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
- [End-to-end tests](#end-to-end-tests)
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
| `/zk/claim` | The whole anonymous claim in the browser: exploit, note, commit (the one wallet signature), relayer steps, proof, claim | [`routes/zk_.claim.tsx`](src/routes/zk_.claim.tsx) |
| `/proofs` | Contracts, Wasm hashes, the Registry gate, drills, a live "Verified source" check from `/v1/verify`, every transaction | [`routes/proofs.tsx`](src/routes/proofs.tsx) |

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

## Cards and motion

- **Cards.** Every card on every page is its own scene ([`components/cards/home.tsx`](src/components/cards/home.tsx), [`pages.tsx`](src/components/cards/pages.tsx)) built from a small kit ([`kit.tsx`](src/components/cards/kit.tsx)): an airbrush object, solid tags and toasts, big numbers, sparkles. Each rests on a poster frame, plays on hover or focus, pauses in place on leave, plays while in view on touch, and holds the poster frame for reduced motion. All values are real chain or proof data.
- **Hero.** A 16 second reel ([`HeroReel.tsx`](src/components/home/HeroReel.tsx)): flat ribbons, the pool fleet freezing, bounty tickets, then an airbrush collage.
- **Rows.** Cards fan out from a stack on entry and page with a spring ([`CardRow.tsx`](src/components/home/CardRow.tsx)).
- **Page color.** The home page background scrubs between palette colors as sections pass ([`useBackgroundScrub.ts`](src/components/home/useBackgroundScrub.ts)).
- **Art.** 25 airbrush objects in [`public/art/obj`](public/art/obj), generated with Higgsfield and trimmed to 640 px or less (1.8 MB in all).

Palette: `#E6F8FF` `#A9E4F7` `#4DB6D6` `#1E7EA0` `#104E6F` `#0B2A3D`.

## Run

```sh
cp .env.example .env     # VITE_API_URL and VITE_RPC_URL, both public
bun install
bun run dev              # http://localhost:3200
```

Production build and preview:

```sh
bun run build
PORT=3201 node .output/server/index.mjs
```

The API allows only the origins in its `CORS_ORIGINS` (default `http://localhost:3200`). From the repo root, `docker compose up` builds this app into a container on port 3200 next to the API.

## Tests and checks

```sh
bun run test         # vitest: amounts, explorer links, alerts, error decoding, commitment validation
bun run typecheck
bun run lint
```

18 pass on 2026-12-24. `bun audit` reports no critical advisories in shipped dependencies (2026-12-25).

## End-to-end tests

A real Chromium drives the deployed pages against the real API and real testnet data. Nothing is mocked: the only intercepted call is an aborted request in the offline-fallback test. It is not part of `bun run test` at the repo root, which stays offline.

```sh
cd web
bun install
bunx playwright install chromium             # once
BASE_URL=http://localhost:3200 API_URL=http://localhost:3700 bun run test:e2e
```

`bun run test:e2e` from the repo root does the same in `web/`. `BASE_URL` and `API_URL` default to the `docker compose up` ports above. Run it against a **production build** (the Docker image or `bun run build`): the dev server sends no CSP, so the header tests fail there. Two Playwright projects run every test: `desktop` (1440x900) and `mobile` (390x844).

| Target | Command |
|---|---|
| Local stack | `docker compose up -d`, wait about 90 s for the indexer, then `bun run test:e2e` |
| Isolated stack | `BASE_URL=http://localhost:3266 API_URL=http://localhost:3766 bun run test:e2e` after `docker compose -p decoy-e2e up -d --build` with `WEB_HOST_PORT=3266 API_HOST_PORT=3766 DB_HOST_PORT=5466 VITE_API_URL=http://localhost:3766 CORS_ORIGINS=http://localhost:3266` |
| Live site, read only | `BASE_URL=https://decoy-web.decoy-backend.workers.dev API_URL=https://decoy-api.decoy-backend.workers.dev bun run test:e2e` |

Useful flags: `--project=desktop`, `-g "@zk"` for the anonymous-claim tests, `-g "^(?!.*@zk)"` to leave them out, `E2E_WORKERS=1` on a slow link. The HTML report lands in `e2e-report/`.

What it covers, per page (`/`, `/fleet`, `/hunt`, `/timeline`, `/lp`, `/proofs`, `/zk`, a 404):

- HTTP status, title, one `h1`, no console error, no page error, no failed request, no horizontal overflow at 390 px.
- Every header link, including ZK, on desktop and in the mobile menu.
- Page content against the same API the page read: tripwire and claimer ids in their shortened form, status, versions, pool rows, event and alert counts, claim transactions, the live verify checks, the commitment from the tripwire's own `commitment_of`.
- `/zk`: the "Live from the API" chip, the nullifier checker (`Spent` for the recorded nullifier, `Not spent` for a random one, a message and no request for bad input), every copy button against the exact command, and the "From recorded proof" fallback with the API aborted.
- Explorer links match `stellar.expert/explorer/testnet/(tx|contract|account)/...` with a valid id, and every external link carries `noopener noreferrer`.
- Security: CSP with a restricted `script-src` (`'self'`, `'unsafe-inline'` for TanStack Start hydration and `'wasm-unsafe-eval'` for the prover; never `'unsafe-eval'`), `X-Frame-Options: DENY`, `nosniff`, HSTS over https, no inline handlers, no foreign scripts, frames or cookies, no origin outside the allowlist, and `<img src=x onerror=alert(1)>` rejected in every input and never rendered.

Tests whose title starts with `@zk` need an API that serves `/v1/zk` and a web build with `/zk`. A deployment from before the ZK release fails them on purpose, so a redeploy is visible.

**Signing is manual.** Albedo asks for a wallet password, so no browser test can sign. The suite checks the UI around it instead: with no wallet, Connect is enabled, Commit, Claim, Poke, Trip breach and Bump TTLs are disabled, and each says why. To check signing by hand, connect a funded testnet wallet on `/hunt`, commit an exploit, wait one ledger and simulate the claim; or press Bump TTLs on `/fleet`. See [Wallet actions](#wallet-actions) for what was confirmed on chain.

## Security

- Production responses carry a Content Security Policy ([`vite.config.ts`](vite.config.ts)): scripts only from this origin, network calls only to the API, Soroban RPC and Horizon, wallet icons from the Stellar Wallets Kit host, Albedo in its own frame, no `object`, no framing. Plus HSTS, `X-Frame-Options: DENY`, `nosniff` and a strict referrer policy.
- Links to the explorer are built only from validated strkeys and 64 hex hashes ([`lib/explorer.ts`](src/lib/explorer.ts)), so injected values never become URLs.
- The anonymous claim ([`/zk/claim`](src/routes/zk_.claim.tsx)) proves in a Web Worker with bb.js and noir_js. The Wasm, the SRS (hash pinned in [`lib/zk/assets.ts`](src/lib/zk/assets.ts)) and the reference exploit are served from `public/zk/`, so no third party sees a hunter prove. The note and a generated recipient key stay in the tab (`sessionStorage`) and are never sent anywhere. It needs no COOP or COEP: single-thread proving takes about a second.
- The app never holds a key. Every write is simulated and signed by the wallet.
- Salts stay in the browser; they are commitment salts, not keys.

## Layout

| Path | What |
|---|---|
| [`src/routes/`](src/routes) | Pages |
| [`src/components/cards/`](src/components/cards) | Card scenes and the scene kit |
| [`src/components/home/`](src/components/home) | Hero, reel, card rows, proof strip, CTA |
| [`src/components/actions/`](src/components/actions) | Wallet bar, keeper panel, hunt flow, action status |
| [`src/components/wallet/`](src/components/wallet) | Stellar Wallets Kit bridge, loaded only in the browser |
| [`src/lib/`](src/lib) | API client, RPC fallback, errors, commitments, explorer links, amounts |
| [`public/art/obj/`](public/art/obj) | Airbrush objects |
| [`Dockerfile`](Dockerfile) | Build and serve with Bun |
