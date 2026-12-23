/**
 * Standalone keeper: no Docker, no database. Anyone can run it, because every
 * call it makes (trip_breach, poke, bump) is permissionless. It uses a fresh
 * friendbot key unless KEEPER_SECRET is set, and never needs the owner key.
 *
 *   bun run keeper                    watch the fleet in proofs/testnet.json
 *   TRIPWIRE_ID=C... bun run keeper   watch another fleet
 *
 * Every INTERVAL_SEC (default 15): trip the fleet if any pool fell below its
 * checkpoint, else poke pools whose value per share rose. bump() every 6 h.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { invoke, read, readProofs, sc, server, submit } from "./lib/chain";

const tripwire = process.env.TRIPWIRE_ID ?? readProofs()?.contracts?.tripwire;
if (!tripwire) throw new Error("no fleet: set TRIPWIRE_ID or run `bun run deploy`");
const INTERVAL = Number(process.env.INTERVAL_SEC ?? 15) * 1000;
const BUMP_EVERY = 6 * 3600 * 1000;

const key = process.env.KEEPER_SECRET ? Keypair.fromSecret(process.env.KEEPER_SECRET) : Keypair.random();
if (!process.env.KEEPER_SECRET) await server.fundAddress(key.publicKey());
const log = (msg: string, extra: object = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
log("keeper started", { tripwire, keeper: key.publicKey(), intervalSec: INTERVAL / 1000 });

/** a/b < c/d with non-negative bigints, the tripwire's breach rule. */
const below = (n: [bigint, bigint], c: [bigint, bigint]) => n[1] > 0n && c[1] > 0n && n[0] * c[1] < c[0] * n[1];
const above = (n: [bigint, bigint], c: [bigint, bigint]) => n[1] > 0n && (c[1] === 0n || n[0] * c[1] > c[0] * n[1]);

let lastBump = 0;
async function tick() {
  const status = (await read(tripwire, "status")) as unknown[];
  if (status[0] !== "Armed") return log("fleet not armed, nothing to do", { status });
  const fleet = (await read(tripwire, "fleet")) as string[];
  for (const pool of fleet) {
    const health = (await read(pool, "decoy_health")) as [bigint, bigint];
    const ckpt = (await read(tripwire, "checkpoint", [sc.addr(pool)])) as [bigint, bigint];
    if (below(health, ckpt)) {
      const r = await submit(key, invoke(tripwire, "trip_breach", [sc.addr(pool)]), "trip_breach");
      return log("BREACH: fleet frozen", { pool, tx: r.proof.hash, ledger: r.proof.ledger });
    }
    if (above(health, ckpt)) {
      const r = await submit(key, invoke(tripwire, "poke", [sc.addr(pool)]), "poke");
      log("poked", { pool, tx: r.proof.hash });
    }
  }
  if (Date.now() - lastBump > BUMP_EVERY) {
    const r = await submit(key, invoke(tripwire, "bump", []), "bump");
    lastBump = Date.now();
    log("bumped TTLs", { tx: r.proof.hash });
  }
}

for (;;) {
  await tick().catch((e) => log("tick failed, retrying next interval", { error: String(e?.message ?? e).slice(0, 300) }));
  await Bun.sleep(INTERVAL);
}
