import { AlertSink } from './alerts/sink.ts';
import { buildApp } from './app.ts';
import { ConfigError, loadConfig, type Config } from './config.ts';
import { FileDeploymentSource } from './lib/deployment.ts';
import { createLogger } from './lib/logger.ts';
import { createPrisma } from './lib/prisma.ts';
import { KeeperKey } from './lib/stellar/keeper-key.ts';
import { createRpcServer } from './lib/stellar/rpc.ts';
import { Soroban } from './lib/stellar/soroban.ts';
import { StellarChain } from './services/chain.ts';
import { PrismaEventStore } from './services/events-store.ts';
import { createEventsIndexer } from './workers/events.ts';
import { Job } from './workers/job.ts';
import { createKeepalive } from './workers/keepalive.ts';
import { createKeeper } from './workers/keeper.ts';

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

const log = createLogger(config.logLevel);
const prisma = createPrisma(config.databaseUrl);
const store = new PrismaEventStore(prisma);
const deployments = new FileDeploymentSource(config.proofsPath, config.tripwireId, log);
const server = createRpcServer(config.rpcUrl, config.rpcAllowHttp);
const soroban = new Soroban(server, config.networkPassphrase, log);
const chain = new StellarChain(
  soroban,
  deployments,
  log,
  config.cacheTtlMs,
  undefined,
  config.cacheStaleMs,
);
const sink = new AlertSink(
  log,
  config.alertWebhookUrl
    ? { url: config.alertWebhookUrl, secret: config.alertWebhookSecret, maxAgeSec: config.alertWebhookMaxAgeSec }
    : null,
);
const key = new KeeperKey(config.keeperSecret, config.isTestnet, soroban, log, config.keeperMinStroops);

const jobs: Job[] = [
  new Job(
    'events',
    config.eventsIntervalSec * 1_000,
    createEventsIndexer({ deployments, soroban, store, sink, log }),
    log,
  ),
];
if (config.keeperEnabled) {
  jobs.push(
    new Job('keeper', config.pokeIntervalSec * 1_000, createKeeper({ deployments, soroban, key, log }), log),
    new Job(
      'keepalive',
      // Ticks often so a low TTL is caught early; shouldBump decides whether to pay.
      Math.min(config.keepaliveIntervalSec, 900) * 1_000,
      createKeepalive({ deployments, soroban, key, store, intervalSec: config.keepaliveIntervalSec, sink, log }),
      log,
    ),
  );
}

const app = await buildApp({ config, logger: log, chain, events: store, alerts: store, db: store, deployments });

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log.info({ signal }, 'shutting down');
  const force = setTimeout(() => {
    log.error('shutdown timed out, exiting');
    process.exit(1);
  }, 20_000);
  try {
    await Promise.all(jobs.map((j) => j.stop()));
    // Each queued webhook is bounded by its 5 s timeout.
    await sink.drain();
    await app.close();
    await prisma.$disconnect();
    clearTimeout(force);
    process.exit(0);
  } catch (err) {
    log.error({ err }, 'error during shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => log.error({ err }, 'unhandled rejection'));

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  log.fatal({ err }, 'failed to start');
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
}

const d = deployments.current();
log.info(
  {
    network: config.isTestnet ? 'testnet' : config.networkPassphrase,
    rpc: config.rpcUrl,
    tripwire: d?.tripwireId ?? null,
    source: d?.source ?? null,
    keeper: config.keeperEnabled,
    corsOrigins: config.corsOrigins,
    alertWebhook: config.alertWebhookUrl ? new URL(config.alertWebhookUrl).origin : null,
    alertWebhookSigned: Boolean(config.alertWebhookSecret),
  },
  d ? 'decoy backend ready' : 'decoy backend ready, tripwire not deployed yet',
);
for (const j of jobs) j.start();
