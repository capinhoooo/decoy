// Cloudflare Workers entry: the API on fetch (src/http/fetch-router.ts, since Fastify cannot run
// on Workers), and the events indexer, keeper and keepalive on Cron Triggers.
import { PrismaPg } from '@prisma/adapter-pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import proofs from '../../proofs/testnet.json' with { type: 'json' };
// Named imports let esbuild drop the rest of zk.json (its transaction XDR) from the bundle.
import { claimerDeployLedger, contracts as zkContracts, costs as zkCosts, zk as zkRun } from '../../proofs/zk.json';
import { PrismaClient as WorkersPrisma } from '../prisma/generated-workers/client.ts';
import { loadConfig } from '../src/config.ts';
import { createFetchRouter } from '../src/http/fetch-router.ts';
import { StaticDeploymentSource } from '../src/lib/deployment.ts';
import { setBackgroundRunner, setInFlightSharing } from '../src/lib/cache.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { PrismaClient } from '../src/lib/prisma.ts';
import { createRuntime } from '../src/runtime.ts';

// A promise settles only in the request that created it, so no load may be shared across requests.
setInFlightSharing(false);
// Stale chain reads are refreshed after the response, kept alive by the request's own waitUntil.
const requestCtx = new AsyncLocalStorage<Ctx>();
setBackgroundRunner((p) => {
  const ctx = requestCtx.getStore();
  if (!ctx) return false;
  ctx.waitUntil(p);
  return true;
});

type Env = Record<string, unknown> & {
  DATABASE_URL: string;
  /** Cloudflare Hyperdrive: pooled connections at the edge, so a request skips the TLS handshake to Neon. */
  HYPERDRIVE?: { connectionString: string };
};
interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

const CRON = { events: '*/5 * * * *', keeper: '*/15 * * * *', keepalive: '0 * * * *' } as const;

// Workers forbid reusing a socket across requests, so each invocation gets its own client;
// the long-lived runtime reaches it through this proxy.
const db = new AsyncLocalStorage<WorkersPrisma>();
const prisma = new Proxy({} as PrismaClient, {
  get(_, key) {
    const client = db.getStore();
    if (!client) throw new Error('no database client outside a request');
    const v = Reflect.get(client, key) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(client) : v;
  },
});

let state: { rt: ReturnType<typeof createRuntime>; handle: (req: Request) => Promise<Response> } | null =
  null;

function init(env: Env) {
  if (state) return state;
  const strings = Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  const config = loadConfig(strings);
  const log = createLogger(config.logLevel, { noCodegen: true });
  const rt = createRuntime(config, {
    prisma,
    deployments: new StaticDeploymentSource(proofs, config.tripwireId, log),
    zkProofs: { contracts: zkContracts, claimerDeployLedger, costs: zkCosts, zk: zkRun },
    noCodegen: true,
  });
  const handle = createFetchRouter({
    chain: rt.chain,
    events: rt.store,
    alerts: rt.store,
    db: rt.store,
    deployments: rt.deployments,
    zk: rt.zk,
    relay: rt.relay,
    corsOrigins: config.corsOrigins,
    rateLimitMax: config.rateLimitMax,
    log: rt.log,
  });
  state = { rt, handle };
  return state;
}

async function withDb<T>(env: Env, ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  const client = new WorkersPrisma({
    adapter: new PrismaPg({ connectionString: env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL, max: 1 }),
  });
  try {
    return await db.run(client, fn);
  } finally {
    ctx.waitUntil(client.$disconnect());
  }
}

export default {
  fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const { handle } = init(env);
    return requestCtx.run(ctx, () => withDb(env, ctx, () => handle(req)));
  },

  async scheduled(controller: { cron: string }, env: Env, ctx: Ctx): Promise<void> {
    const { rt } = init(env);
    await withDb(env, ctx, async () => {
      if (controller.cron === CRON.events) await rt.events();
      else if (controller.cron === CRON.keeper && rt.config.keeperEnabled) await rt.keeper();
      else if (controller.cron === CRON.keepalive && rt.config.keeperEnabled) await rt.keepalive();
    });
  },
};
