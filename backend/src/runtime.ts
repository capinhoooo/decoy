import { AlertSink } from './alerts/sink.ts';
import type { Config } from './config.ts';
import { FileDeploymentSource, type DeploymentSource } from './lib/deployment.ts';
import { createLogger } from './lib/logger.ts';
import type { PrismaClient } from './lib/prisma.ts';
import { KeeperKey } from './lib/stellar/keeper-key.ts';
import { createRpcServer } from './lib/stellar/rpc.ts';
import { Soroban } from './lib/stellar/soroban.ts';
import { StellarChain } from './services/chain.ts';
import { PrismaEventStore } from './services/events-store.ts';
import { createEventsIndexer } from './workers/events.ts';
import { createKeepalive } from './workers/keepalive.ts';
import { createKeeper } from './workers/keeper.ts';

export interface RuntimeDeps {
  prisma: PrismaClient;
  /** Defaults to the proofs file on disk; Workers have no disk and pass the bundled proofs. */
  deployments?: DeploymentSource;
  /** The runtime forbids eval (Cloudflare Workers). */
  noCodegen?: boolean;
}

/** Everything the server, Netlify and Cloudflare entries share: no HTTP framework, no listening, no timers. */
export function createRuntime(config: Config, deps: RuntimeDeps) {
  const log = createLogger(config.logLevel, { noCodegen: deps.noCodegen });
  const { prisma } = deps;
  const store = new PrismaEventStore(prisma);
  const deployments =
    deps.deployments ?? new FileDeploymentSource(config.proofsPath, config.tripwireId, log);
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
    chain,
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
