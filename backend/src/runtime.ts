import { AlertSink } from './alerts/sink.ts';
import { buildApp } from './app.ts';
import type { Config } from './config.ts';
import { FileDeploymentSource } from './lib/deployment.ts';
import { createLogger } from './lib/logger.ts';
import { createPrisma } from './lib/prisma.ts';
import { KeeperKey } from './lib/stellar/keeper-key.ts';
import { createRpcServer } from './lib/stellar/rpc.ts';
import { Soroban } from './lib/stellar/soroban.ts';
import { StellarChain } from './services/chain.ts';
import { PrismaEventStore } from './services/events-store.ts';
import { createEventsIndexer } from './workers/events.ts';
import { createKeepalive } from './workers/keepalive.ts';
import { createKeeper } from './workers/keeper.ts';

/** Everything the server and the Netlify functions share: no listening, no timers. */
export function createRuntime(config: Config) {
  const log = createLogger(config.logLevel);
  const prisma = createPrisma(config.databaseUrl);
  const store = new PrismaEventStore(prisma);
  const deployments = new FileDeploymentSource(config.proofsPath, config.tripwireId, log);
  const soroban = new Soroban(
    createRpcServer(config.rpcUrl, config.rpcAllowHttp),
    config.networkPassphrase,
    log,
  );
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
      ? {
          url: config.alertWebhookUrl,
          secret: config.alertWebhookSecret,
          maxAgeSec: config.alertWebhookMaxAgeSec,
        }
      : null,
  );
  const key = new KeeperKey(
    config.keeperSecret,
    config.isTestnet,
    soroban,
    log,
    config.keeperMinStroops,
  );
  return {
    config,
    log,
    prisma,
    store,
    deployments,
    sink,
    app: () =>
      buildApp({
        config,
        logger: log,
        chain,
        events: store,
        alerts: store,
        db: store,
        deployments,
      }),
    events: createEventsIndexer({ deployments, soroban, store, sink, log }),
    keeper: createKeeper({ deployments, soroban, key, log }),
    keepalive: createKeepalive({
      deployments,
      soroban,
      key,
      store,
      intervalSec: config.keepaliveIntervalSec,
      sink,
      log,
    }),
  };
}
