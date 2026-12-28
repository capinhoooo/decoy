<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy backend

**The keeper, the events indexer, the keepalive worker, the alert rules and the read API for the Decoy fleet.**

Bun, Fastify 5 and Prisma 7 on Postgres. Every write it makes (`poke`, `trip_breach`, `bump`) is permissionless on chain, so the keeper key holds no special power. Every read is a public chain read, cached for 5 seconds and served stale up to 60 seconds while it refreshes.

![runtime](https://img.shields.io/badge/runtime-Bun%201.4.4-0B2A3D)
![api](https://img.shields.io/badge/Fastify-5.12.10-1E7EA0)
![db](https://img.shields.io/badge/Prisma-7.10.1-1E7EA0)
![tests](https://img.shields.io/badge/tests-474%20passing-4DB6D6)

[Root README](../README.md)

</div>

## Contents

- [What runs](#what-runs)
- [API](#api)
- [ZK relayer](#zk-relayer)
- [Workers](#workers)
- [Alerts](#alerts)
- [GitHub vulnerability reports](#github-vulnerability-reports)
- [Configuration](#configuration)
- [Run](#run)
- [Tests](#tests)
- [Layout](#layout)
- [Security](#security)
- [Stellar details worth knowing](#stellar-details-worth-knowing)

## What runs

| Part | Cadence | File |
|---|---|---|
| REST API on `:3700` | on request | [`src/routes/v1.ts`](src/routes/v1.ts), [`src/routes/health.ts`](src/routes/health.ts) |
| Keeper: breach check, `trip_breach`, `poke` | every `POKE_INTERVAL_SEC`, default 300 s | [`src/workers/keeper.ts`](src/workers/keeper.ts#L38) |
| Events indexer | every `EVENTS_INTERVAL_SEC`, default 10 s | [`src/workers/events.ts`](src/workers/events.ts) |
| ZK claimer events (when `ZK_CLAIMER_ID` is set) | after each events-indexer pass, once the GitHub reporter has run | [`src/workers/zk-events.ts`](src/workers/zk-events.ts) |
| Keepalive: `bump`, then owner dependencies | ticks every 15 min; bumps every `KEEPALIVE_INTERVAL_SEC` (6 h), or early, at most hourly, when any entry has under 1 day. Each tick also reads the owner's smart account, policy and verifiers (from `governance` in the proofs file) and extends them and their code to 30 days when any has under 7 | [`src/workers/keepalive.ts`](src/workers/keepalive.ts#L30) |
| Alert rules and webhook sink | on every indexed event and TTL read | [`src/alerts/rules.ts`](src/alerts/rules.ts), [`src/alerts/sink.ts`](src/alerts/sink.ts) |
| GitHub vulnerability reports (off by default) | after each events-indexer tick and before the ZK pass, at most once a minute | [`src/github/reporter.ts`](src/github/reporter.ts) |

## API

Routes are `GET` except the [ZK relayer](#zk-relayer)'s `POST /v1/zk/relay/*`. Responses set `cache-control: public, max-age=5` where the data is a chain read.

| Route | What | Example |
|---|---|---|
| `/health` | Process, database and deployment status | `{"status":"ok","db":"ok","deployed":true}` |
| `/v1/status` | Tripwire state, config, tag hash, versions, owner, sentinel, pending patch | `{"state":"armed","identical":true,"versions":[2,2,2]}` (trimmed) |
| `/v1/fleet` | Every pool: role, executable (`externalRef`, owner, tag), version, paused, reserves, health and checkpoint, TTLs | `{"index":0,"role":"decoy","version":2,"executable":"externalRef"}` (trimmed) |
| `/v1/events` | Indexed contract events, newest first, cursor paging (`limit` 1 to 100, `before`, `kind`) | `{"events":[...],"next":"..."}` |
| `/v1/alerts` | Monitors that fired | `{"severity":"info","monitorId":"Info.1.M.2","ledger":6389434}` |
| `/v1/errors` | Contract error codes by contract, for clients that decode simulation errors | |
| `/v1/proofs` | `proofs/testnet.json` without XDR | |
| `/v1/verify` | Live checks: the tripwire, the tag and the frozen build run this repo's builds (hashes from `proofs/testnet.json`), every pool follows the tag, the tag is the Registry's latest version (frozen: the frozen build), and both the tripwire and the tag Wasm record the SEP-58 build in `proofs/testnet.json` (`sep58-build`), and, after `bun run govern`, the owner is the recorded smart account with its threshold (`owner-multisig`) | `{"verified":true,"checks":[{"id":"tag-published","ok":true}]}` (trimmed) |
| `/v1/commitment` | `commitment_of(hunter, exploit, salt)` from the tripwire, plus `committed_at` | see the [root README](../README.md#a-against-the-local-api) |
| `/v1/zk` | Anonymous ZK claims ([docs](../docs/zk-anonymous-claims.md)): the claimer and its fleet, status, versions, tree `nextIndex` and `latestRoot`, the 200 newest indexed claimer events, claims with a live `spent` flag, measured limits from `proofs/zk.json`. `{"deployed":false}` when the ZK ids are unset | `{"tree":{"depth":20,"nextIndex":3},"claims":[{"spent":true}]}` (trimmed) |
| `/v1/zk/nullifier/:hash` | `is_spent(hash)` on the claimer; `hash` is 64 lowercase hex, anything else is a 400. 20 a minute per IP | `{"nullifierHash":"0a50…","spent":true}` |
| `/v1/zk/leaves` | Every indexed `committed` leaf of the claimer in index order, so a hunter can rebuild the tree after the RPC's 7 day retention. `from` (default 0) and `limit` (1 to 1,000, default 1,000); `nextIndex` is the index to ask for next. Postgres only, no RPC call. A gap in the indexed leaves is a 503 `ZK_LEAVES_INCOMPLETE`, never a list with a hole. Untrusted by design: `zk:claim` recomputes every root and compares the last with the claimer's `latest_root` | `{"claimer":"CDZO…","leaves":[{"index":0,"leaf":"0049…","root":"1ae4…","ledger":6482335,"txHash":"a5cd…"}],"nextIndex":3}` (trimmed) |

| `/v1/zk/tx/:hash` | `getTransaction` status of any tx, so the web can finish a relay call that answered `PENDING`. `hash` is 64 lowercase hex. 20 a minute per IP, kept out of the access log. 404 `NOT_DEPLOYED` when the ZK ids are unset | `{"txHash":"e5dc…","status":"SUCCESS","ledger":6482372}` |

Inputs are validated with JSON schemas; strkeys are checked with the SDK, salts must be 64 hex characters.

## ZK relayer

Off unless `ZK_RELAYER_SECRET` is set (every relay route is then a 404 `NOT_ENABLED`); `/v1/zk/relay/fund` also needs `ZK_FAUCET_SECRET`. Testnet only: config refuses the keys on any other network. The relayer lets the website run an [anonymous claim](../docs/zk-anonymous-claims.md) with the hunter's account touching nothing but its own `commit`, which the hunter signs in the browser. It mirrors `bun run zk:claim` in [`scripts/`](../scripts/src/zk-claim.ts) and lives in [`src/services/zk-relay.ts`](src/services/zk-relay.ts).

| Route (`POST`, `application/json`) | Body | Answer |
|---|---|---|
| `/v1/zk/relay/announce` | `{"wasmHash":"<64 lowercase hex>"}` | `{"status","txHash","ledger","exploit"}`. Already announced: `ALREADY_DONE`, `txHash` null, the existing exploit |
| `/v1/zk/relay/upload` | `{"wasm":"<padded base64>"}`, at most 64 KiB of Wasm with the module header | `{"status","txHash","ledger","wasmHash"}`. 409 `ZK_NOT_ANNOUNCED` before the announcement, so the hash is never revealed early. Already on chain: `ALREADY_DONE` |
| `/v1/zk/relay/deploy` | `{"wasmHash"}` | `{"status","txHash","ledger","exploit"}`. 409 `ZK_NOT_ANNOUNCED` or `WASM_NOT_UPLOADED`; deployed: `ALREADY_DONE` |
| `/v1/zk/relay/fund` | `{"exploit":"C…"}` | `{"status","exploit","txHashes":[…],"transfers":[{"token","amount","status","txHash","ledger"}]}` |
| `/v1/zk/relay/claim` | `{"proof":"<base64 of 7,616 bytes>","publicInputs":<one 384 hex string, or 6 strings of 64 hex as bb.js returns them, 0x optional>,"recipient":"G… or C…","wasmHash"}` | `{"status","txHash","ledger","envelopeBytes"}` |

`status` is `SUCCESS` (200), `ALREADY_DONE` (200) or `PENDING` (202): waiting stops after 20 s, and the client polls `GET /v1/zk/tx/:hash`. Every route calls only `ZK_CLAIMER_ID`, after checking once per process that the claimer hunts on `ZK_TRIPWIRE_ID`. Every transaction is simulated first and refused when:

- the simulation fails: claimer codes 300 to 313 and the unambiguous tripwire codes become their own codes, for example 409 `ZK_NULLIFIER_USED`, 409 `ZK_NO_USABLE_ROOT`, 422 `ZK_PROOF_REJECTED`, 409 `FLEET_NOT_ARMED`;
- it asks for any signature beyond the fee payer's envelope (422 `RELAY_REFUSED`): only the claimer's own address credentials pass, the same guard as [`scripts/src/lib/auth-guard.ts`](../scripts/src/lib/auth-guard.ts), because the exploit runs inside `claim_anon` and could `require_auth` the relayer;
- its fee is above `ZK_RELAY_MAX_FEE_XLM` (422 `FEE_TOO_HIGH`);
- the endpoint already sent `ZK_RELAY_DAILY_CAP` transactions this UTC day (429 `DAILY_CAP_REACHED`), counted in Postgres so every instance shares it.

The claim's public inputs are checked against the recipient, the tripwire and the Wasm hash before any RPC call. Each relay route allows 6 requests a minute per IP and is kept out of the access log; the proof, the public inputs and the keys never reach the logs.

**Fund is a testnet convenience, not part of the protocol.** The reference exploit deposits the decoy's reserves, so it needs capital. Real hunters fund their own exploit from capital not linked to them. This route has the ZK fleet's admin (the issuer of its test tokens) send the decoy's current reserves of each token, at most 10,000 per token, only to an exploit whose Wasm hash is announced and whose address the claimer reports via `exploit_of`, once per exploit and token (`zk-fund:` rows; a transfer that never landed is retried after its time bound). The linkage caveat: the funding transactions are public and come from the admin, and the API operator sees the IP that asked, so this anonymity holds against chain observers only, never against the operator. The same holds for every relay call: use Tor or a VPN if that matters.

Accounts: the relayer pays every fee and must hold XLM (on testnet, fund it once with friendbot; it is never topped up inside a request). An empty relayer logs `alert: ZK_RELAYER_UNFUNDED` and answers 503 `RELAYER_UNAVAILABLE`. Two calls racing on its sequence number answer 503 `RELAYER_BUSY`; retry.

Bookkeeping uses the existing `Cursor` table (`zk-relay:<endpoint>:<day>` counters and `zk-fund:` markers), so there is no migration.

RPC calls per request, each one Workers subrequest, plus the request's Postgres connection. The first relay call in a process adds 1 for the claimer scope check. The cap is 45 per request ([`RPC_BUDGET`](src/services/zk-relay.ts)); past it the request fails with 503 `RPC_BUDGET` or answers `PENDING`. Counts are asserted in `test/zk-relay.test.ts` (`bun test test/zk-relay.test.ts -t "documented table"`):

| Route | Done already | Sent, confirmed at the first poll | Sent, still pending at 20 s |
|---|---|---|---|
| announce | 2 | 5 | 17 |
| upload | 2 | 6 | 18 |
| deploy | 3 | 7 | 19 |
| fund (two transfers) | 8 | 15 | 24, second transfer `NOT_SENT` |
| claim | n/a | 4 | 16 |
| `GET /v1/zk/tx/:hash` | 1 | | |

A transient RPC error retries a call once, and `TRY_AGAIN_LATER` resends up to twice; both count against the same cap.

## Workers

### Keeper

[`planKeeper`](src/workers/keeper.ts#L21) reads every pool's value per share and checkpoint. One breach freezes the whole fleet, so a fall always wins: it sends `trip_breach` for that pool and nothing else. Otherwise it pokes pools whose value per share strictly rose, since an equal poke is a paid no-op. If another keeper acts first, the chain refuses and the keeper logs it.

The keeper drills in the root README froze a drained fleet 4 ledgers after the drain, and 2 ledgers with only the standalone keeper script.

### Events indexer

Pages `getEvents` for the tripwire and every pool. `getEvents` takes at most 5 filters of at most 5 contract ids each ([`buildFilters`](src/workers/events.ts#L24)). Testnet RPC scans at most 10,000 ledgers per call, so an empty page is not the end: the indexer reads the ledger from the cursor's TOID ([`cursorLedger`](src/workers/events.ts#L33)) and keeps paging until it reaches the latest ledger. New pools from `deploy_fleet` and `rotate_decoy` are added to the filter set as they appear.

### ZK claimer events

With `ZK_CLAIMER_ID` and `ZK_TRIPWIRE_ID` set, each events tick also pages `getEvents` for the claimer alone ([`createZkEventsIndexer`](src/workers/zk-events.ts)) and stores `committed`, `announced` and `anon_claimed` in the same `ChainEvent` table, so they outlive the RPC's 7 day retention. Rows are keyed `zk:<claimer>` instead of a tripwire id and the cursor is `zk-events:<claimer>`, so `/v1/events`, alerts, GitHub reports, the keeper and verify never see them, and no migration is needed. The decoder ([`decodeZkEvent`](src/lib/stellar/zk-events.ts)) accepts only the claimer's three structs with exact fields: 32-byte hashes, `u32`, checksummed addresses. Anything else stops the pass before its page is stored and logs `ZK_EVENTS_FAILED`; the fleet's pass is never blocked. The first run starts at `ZK_START_LEDGER`, else the claimer's deploy ledger from `proofs/zk.json`, else the oldest retained ledger.

### Keepalive

[`shouldBump`](src/workers/keepalive.ts#L30) bumps on schedule, or early when any entry is within a day of expiry. Testnet rent was spiked in December 2026, so the contracts extend only to 7 days at a time and this worker is load-bearing.

`bump()` does not reach the tripwire's owner: an OpenZeppelin smart account, its weighted policy and two verifiers, none of them ours. [`governance-ttl.ts`](src/lib/stellar/governance-ttl.ts) reads their instances and code and, under 7 days, sends one permissionless `ExtendFootprintTTL` to 30 days ([`Soroban.extendTtl`](src/lib/stellar/soroban.ts)). An archived one logs `GOVERNANCE_ARCHIVED`; a failed extension logs `GOVERNANCE_KEEPALIVE_FAILED`. On 2026-12-25 the weighted policy had 0.6 days left before this existed.

## Hosting on Netlify

The hosted API runs as Netlify Functions ([`netlify.toml`](netlify.toml), site base directory `backend`):

| Function | What | When |
|---|---|---|
| [`api.mts`](netlify/functions/api.mts) | Every route, replayed into Fastify with `inject()` | Each request |
| [`events.mts`](netlify/functions/events.mts) | One events-indexer pass | Every 5 min |
| [`keeper.mts`](netlify/functions/keeper.mts) | One keeper pass (`poke` or `trip_breach`) | Every 15 min |
| [`keepalive.mts`](netlify/functions/keepalive.mts) | `bump`, then the owner's dependencies | Hourly |

Postgres is Netlify Database; [`netlify/database/migrations`](netlify/database/migrations) mirrors `prisma/migrations` and Netlify applies it on each Git-triggered deploy. [`src/netlify.ts`](src/netlify.ts) maps `NETLIFY_DB_URL` to `DATABASE_URL` and bundles `proofs/testnet.json`, and [`src/runtime.ts`](src/runtime.ts) is the wiring the server and the functions share. Functions run on Node, so `light-my-request` is pinned to 6.6.0 (its 6.8 `require()`s the ESM-only `cookie` 2). Runtime env on the site: `CORS_ORIGINS`, `KEEPER_ENABLED`, `NODE_ENV`, `LOG_LEVEL`. With no `KEEPER_SECRET`, each function instance uses a fresh friendbot-funded testnet key.

## Alerts

| Monitor | Severity | Fires when |
|---|---|---|
| `Info.1.M.1` | critical | The fleet froze (claim or breach) |
| `Info.1.M.2` | info | A decoy was rotated |
| `Tamper.1.M.1` | high | A patch was proposed |
| `Tamper.1.M.2` | info | A patch was applied |
| `Tamper.3.M.3` | critical | A breach froze the fleet |
| `Elevation.1.M.1` | critical | An ownership transfer started, was cancelled or completed |
| `Repudiate.1.M.1` | critical | The tag hash changed without a freeze or patch event |
| `DoS.2.M.1` | high | An entry expires in under a day |

Each alert is a structured log line, a row in the `Alert` table and an entry in `/v1/alerts`. With `ALERT_WEBHOOK_URL` set it is also posted with `X-Decoy-Signature: sha256=<HMAC of the body>` ([`signBody`](src/alerts/sink.ts#L15)), 5 s timeout, bounded queue. Alerts are idempotent per cause across restarts and indexer rewinds, and only causes newer than `ALERT_WEBHOOK_MAX_AGE_SEC` are posted.

## GitHub vulnerability reports

When a claim is indexed, the backend can file a private vulnerability report in the protected protocol's GitHub repository, through [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability). It never opens a public issue. The report goes to `POST /repos/{owner}/{repo}/security-advisories/reports` and lands in the repo's Security tab in triage, visible only to maintainers. It lists the exploit contract and its Wasm hash, the claim tx (with Stellar Lab and stellar.expert links), hunter, payout address, bounty, ledger, the events in the claim tx, and how to reproduce. Every on-chain value is checked (StrKey, 64 hex, digits) before it goes into the Markdown.

It is off unless `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_REPORT_REPO` are all set. Setup:

1. Register a GitHub App (Settings, Developer settings, GitHub Apps, New GitHub App). Untick Webhook "Active". Repository permissions: **Repository security advisories: Read and write** (Metadata: Read-only is added automatically). No organization or account permissions. Choose "Any account" if another owner will install it.
2. On the App page, note the **Client ID**, then generate a private key and convert it for WebCrypto: `openssl pkcs8 -topk8 -nocrypt -in app.pem -out app.pk8.pem`.
3. The protocol team installs the App with "Only select repositories" set to their repo, and enables private vulnerability reporting (repo Settings, Advanced Security, Private vulnerability reporting, Enable). It works on public repos only. A custom `VULNERABILITY_REPORT.yml` or "Require a CWE assignment" can make GitHub reject these reports with 422.
4. Set the three keys. On Workers: `wrangler secret put GITHUB_APP_PRIVATE_KEY < app.pk8.pem`, plus `GITHUB_APP_ID` and `GITHUB_REPORT_REPO`. Apply the migration first (`bun run db:migrate`); the image does this on start.

Each run mints an RS256 App JWT with WebCrypto, looks up the repo's installation, takes an installation token narrowed to that one repo (cached until 5 minutes before it expires), and files reports one at a time, at least 1 s apart. A run sends at most 3 reports, because GitHub accepts 5 per reporter per repo per day.

`GithubReport` rows, keyed by claim tx hash, make it file once per claim:

| Status | Meaning | What happens |
|---|---|---|
| `pending` | Queued, or a definite failure (4xx, token or installation error) | Retried with backoff from 1 min doubling to 6 h, or later if GitHub sends `retry-after`. Logs `alert: GITHUB_REPORT_FAILED` |
| `sending` | A request is in flight | A row left here over 10 min (the process died) becomes `unknown` |
| `filed` | GitHub returned a `ghsa_id` | Stored with the report URL |
| `unknown` | Timeout, dropped connection or 5xx on the create call: GitHub may hold the report | Never resent automatically. Logs `alert: GITHUB_REPORT_UNCONFIRMED`. Check the repo's advisories for the tx hash, then set `status` to `filed` (with `ghsaId`) or back to `pending` |

Only claims newer than `GITHUB_REPORT_MAX_AGE_SEC` (default 1 day) are queued, so turning this on does not file for old claims. Raise it to report an earlier claim, for example in a demo. Logs never include the token, the JWT or the key.

## Configuration

Copy [`.env.example`](.env.example) to `.env` for `bun run dev`; `docker compose` sets its own values. Nothing in it is secret except `KEEPER_SECRET`, `ALERT_WEBHOOK_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `ZK_RELAYER_SECRET` and `ZK_FAUCET_SECRET`, which stay empty in the repo. On Workers set them with `wrangler secret put`, never as vars.

| Variable | Default | Notes |
|---|---|---|
| `APP_PORT` | 3700 | |
| `CORS_ORIGINS` | `http://localhost:3200` | Comma separated bare origins; `*` is rejected |
| `TRUST_PROXY` | empty | CIDRs whose `X-Forwarded-For` is trusted; `true` is rejected |
| `RATE_LIMIT_MAX` | 120 | Requests per minute per IP |
| `DATABASE_URL` | local Postgres | |
| `RPC_URL`, `NETWORK_PASSPHRASE` | testnet | |
| `TRIPWIRE_ID`, `PROOFS_PATH` | from `../proofs/testnet.json` | |
| `KEEPER_ENABLED`, `KEEPER_SECRET`, `KEEPER_MIN_XLM` | true, empty, 1000 | Empty secret on testnet uses an ephemeral friendbot key that tops itself up |
| `POKE_INTERVAL_SEC`, `EVENTS_INTERVAL_SEC`, `KEEPALIVE_INTERVAL_SEC` | 300, 10, 21600 | |
| `CACHE_TTL_MS`, `CACHE_STALE_MS` | 5000, 60000 | Chain reads are served stale up to 60 s while one refresh runs |
| `ALERT_WEBHOOK_URL`, `ALERT_WEBHOOK_SECRET`, `ALERT_WEBHOOK_MAX_AGE_SEC` | empty, empty, 3600 | https, or http only to a local host |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_REPORT_REPO` | empty | All three or none. Client ID or App ID; PKCS#8 PEM; `owner/repo` ([setup](#github-vulnerability-reports)) |
| `GITHUB_REPORT_SEVERITY`, `GITHUB_REPORT_MAX_AGE_SEC` | critical, 86400 | |
| `ZK_CLAIMER_ID`, `ZK_TRIPWIRE_ID` | empty (compose, Workers and `.env.example` set the testnet ZK fleet) | Both or neither; contract strkeys. Both empty turns `/v1/zk` off |
| `ZK_START_LEDGER` | empty | First ledger to index for the claimer; defaults to `claimerDeployLedger` in `proofs/zk.json` when that file names the same claimer |
| `ZK_RELAYER_SECRET` | empty | Secret. S… seed of the [relayer](#zk-relayer), testnet only; empty turns `POST /v1/zk/relay/*` off. Must differ from the other keys |
| `ZK_FAUCET_SECRET` | empty | Secret. S… seed of the ZK fleet's admin, for `/v1/zk/relay/fund` only; needs `ZK_RELAYER_SECRET` |
| `ZK_RELAY_DAILY_CAP`, `ZK_RELAY_MAX_FEE_XLM` | 50, 100 | Transactions per relay route per UTC day, across instances; max simulated fee per relayed tx |

## Run

With Docker, from the repo root:

```sh
docker compose up
```

Without Docker for the API:

```sh
docker compose up -d db        # or use the dev profile to publish Postgres on 127.0.0.1:5433
cd backend
cp .env.example .env
bun install
bun run db:generate            # Prisma 7 does not generate on install
bun run db:migrate
bun run dev
```

The image runs migrations on start ([`Dockerfile`](Dockerfile)), mounts `../proofs` read-only, and publishes the API on `127.0.0.1:3700` only.

## Tests

```sh
bun run test   # bun test with a 30 s per-test timeout for slow machines
bun run typecheck
bun run lint
```

474 pass across 20 files in [`test/`](test): routes, the ZK relayer (driven by the recorded testnet claim and funding transactions, its auth guards, daily cap, RPC budget and Fastify parity), config, deployment loading, events paging, ZK claimer events (decoded from real testnet XDR), `/v1/zk`, `/v1/zk/leaves` (paging, gaps, parity with the Workers router) and nullifier validation, alerts and the webhook signature, GitHub reports (report Markdown, JWT signature, API calls, idempotency, retries), fee handling, the keeper plan and key, workers, hardening (stack traces, CORS, rate limit), the Soroban client and the cache. `bun audit` reports no critical advisories (2026-12-25).

## Layout

| Path | What |
|---|---|
| [`src/app.ts`](src/app.ts) | Fastify app: helmet, CORS, rate limit, error handler |
| [`src/config.ts`](src/config.ts) | Environment parsing with bounds |
| [`src/routes/`](src/routes) | `/health` and `/v1` |
| [`src/services/chain.ts`](src/services/chain.ts) | Route-facing chain reads with the stale-while-revalidate cache |
| [`src/services/events-store.ts`](src/services/events-store.ts) | Event storage and paging |
| [`src/services/zk.ts`](src/services/zk.ts) | `/v1/zk` reads: claimer and tripwire views, indexed claimer events, `is_spent`, and the leaves for `/v1/zk/leaves` |
| [`src/services/zk-relay.ts`](src/services/zk-relay.ts), [`src/routes/zk-relay.ts`](src/routes/zk-relay.ts) | The ZK relayer: simulate, guard, cap, sign, send, poll; its Fastify routes |
| [`src/lib/stellar/auth-guard.ts`](src/lib/stellar/auth-guard.ts) | Auth entries the relayer and faucet refuse to sign |
| [`src/workers/`](src/workers) | Keeper, events, keepalive, job runner |
| [`src/alerts/`](src/alerts) | Rules and webhook sink |
| [`src/github/`](src/github) | App JWT (WebCrypto), GitHub client, report Markdown, reporter and its store |
| [`src/lib/stellar/`](src/lib/stellar) | RPC client, Soroban send path, tripwire reads, TTL, error decoding, keeper key |
| [`src/lib/cache.ts`](src/lib/cache.ts) | `TtlCache` |
| [`prisma/`](prisma) | Schema (`ChainEvent`, `Cursor`, `Alert`, `GithubReport`) and migrations |

## Security

- No stack traces reach clients in any environment; one error handler returns a code and a message.
- Helmet sets a strict CSP (`default-src 'none'`), HSTS, `nosniff` and frame denial on every response.
- CORS is an allowlist; the rate limit is per IP and only trusts configured proxies.
- Inputs are schema-validated; strkeys are checksum-checked; database access goes through Prisma.
- The ZK relayer signs only calls to the configured claimer whose simulation asks for no signature, and the faucet only its exact transfer; both keys are optional, testnet only, and capped per day and per fee.
- Keys: the keeper key is optional and unprivileged; the webhook secret signs, never travels. The GitHub App key only signs short-lived JWTs; its tokens reach one repo, live in memory, and redirects are refused so they never leave api.github.com.
- Postgres is never published on the host by default.
- Nullifier lookups never reach the logs: the route is left out of the access log and the Worker runs with invocation logs off, so no log pairs a client IP with a hash a later claim reveals.

## Stellar details worth knowing

- **Fees above `uint32`.** With rent spiked, fee plus resource fee can exceed 4,294,967,295 stroops and `TransactionBuilder.build()` throws. [`signAssembled`](src/lib/stellar/soroban.ts#L85) sets the inner fee to 0 with the real resource fee, then wraps it in a fee bump, the same recipe the Stellar CLI uses.
- **7-day RPC retention.** Public testnet RPC forgets transactions after about 120,960 ledgers, so `/v1/proofs` and the repo keep the full XDR.
- **`ExternalRef` is invisible to explorers.** `/v1/fleet` decodes each pool's instance entry and returns the owner and tag, so the web can show it.
