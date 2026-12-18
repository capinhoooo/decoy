<div align="center">

<img src="../web/public/brand/mark.svg" alt="Decoy" width="96" height="96" />

# Decoy backend

**The keeper, the events indexer, the keepalive worker, the alert rules and the read API for the Decoy fleet.**

Bun, Fastify 5 and Prisma 7 on Postgres. Every write it makes (`poke`, `trip_breach`, `bump`) is permissionless on chain, so the keeper key holds no special power. Every read is a public chain read, cached for 5 seconds and served stale up to 60 seconds while it refreshes.

![runtime](https://img.shields.io/badge/runtime-Bun%201.4.4-0B2A3D)
![api](https://img.shields.io/badge/Fastify-5.12.10-1E7EA0)
![db](https://img.shields.io/badge/Prisma-7.10.1-1E7EA0)
![tests](https://img.shields.io/badge/tests-188%20passing-4DB6D6)

[Root README](../README.md)

</div>

## Contents

- [What runs](#what-runs)
- [API](#api)
- [Workers](#workers)
- [Alerts](#alerts)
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
| Keepalive: `bump` | ticks every 15 min; bumps every `KEEPALIVE_INTERVAL_SEC` (6 h), or early, at most hourly, when any entry has under 1 day | [`src/workers/keepalive.ts`](src/workers/keepalive.ts#L24) |
| Alert rules and webhook sink | on every indexed event and TTL read | [`src/alerts/rules.ts`](src/alerts/rules.ts), [`src/alerts/sink.ts`](src/alerts/sink.ts) |

## API

All routes are `GET`. Responses set `cache-control: public, max-age=5` where the data is a chain read.

| Route | What | Example |
|---|---|---|
| `/health` | Process, database and deployment status | `{"status":"ok","db":"ok","deployed":true}` |
| `/v1/status` | Tripwire state, config, tag hash, versions, owner, sentinel, pending patch | `{"state":"armed","identical":true,"versions":[2,2,2]}` (trimmed) |
| `/v1/fleet` | Every pool: role, executable (`externalRef`, owner, tag), version, paused, reserves, health and checkpoint, TTLs | `{"index":0,"role":"decoy","version":2,"executable":"externalRef"}` (trimmed) |
| `/v1/events` | Indexed contract events, newest first, cursor paging (`limit` 1 to 100, `before`, `kind`) | `{"events":[...],"next":"..."}` |
| `/v1/alerts` | Monitors that fired | `{"severity":"info","monitorId":"Info.1.M.2","ledger":6389434}` |
| `/v1/errors` | Contract error codes by contract, for clients that decode simulation errors | |
| `/v1/proofs` | `proofs/testnet.json` without XDR | |
| `/v1/commitment` | `commitment_of(hunter, exploit, salt)` from the tripwire, plus `committed_at` | see the [root README](../README.md#a-against-the-local-api) |

