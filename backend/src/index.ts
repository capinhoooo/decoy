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

