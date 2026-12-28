import { dirname, join } from 'node:path';
import { AlertSink } from './alerts/sink.ts';
import type { Config } from './config.ts';
import { GithubClient } from './github/client.ts';
import { GithubReporter } from './github/reporter.ts';
import { PrismaReportStore } from './github/store.ts';
import { FileDeploymentSource, type DeploymentSource } from './lib/deployment.ts';
import { createLogger } from './lib/logger.ts';
import type { PrismaClient } from './lib/prisma.ts';
import { KeeperKey } from './lib/stellar/keeper-key.ts';
import { createRpcServer } from './lib/stellar/rpc.ts';
import { Soroban } from './lib/stellar/soroban.ts';
import { StellarChain } from './services/chain.ts';
import { PrismaEventStore } from './services/events-store.ts';
import { ZkService } from './services/zk.ts';
import { PrismaRelayStore, ZkRelayService } from './services/zk-relay.ts';
import { NO_LIMITS, readZkProofs, zkFacts } from './lib/zk-proofs.ts';
import { createEventsIndexer } from './workers/events.ts';
import { createZkEventsIndexer, withZkPass } from './workers/zk-events.ts';
import { createKeepalive } from './workers/keepalive.ts';
import { createKeeper } from './workers/keeper.ts';

export interface RuntimeDeps {
  prisma: PrismaClient;
  /** Defaults to the proofs file on disk; Workers have no disk and pass the bundled proofs. */
  deployments?: DeploymentSource;
  /** The runtime forbids eval (Cloudflare Workers). */
  noCodegen?: boolean;
  /** proofs/zk.json content; defaults to the file next to PROOFS_PATH. Only read when ZK is on. */
  zkProofs?: unknown;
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
  const mainIndexer = createEventsIndexer({ deployments, soroban, store, sink, log });
  const zkCfg = config.zk;
  const facts = zkCfg
    ? zkFacts(
        deps.zkProofs !== undefined
          ? deps.zkProofs
          : readZkProofs(join(dirname(config.proofsPath), 'zk.json'), log),
        zkCfg.claimerId,
        log,
      )
    : null;
  const zk = new ZkService(zkCfg, {
    soroban,
    events: store,
    log,
    network: config.isTestnet ? 'testnet' : config.networkPassphrase,
    limits: facts?.limits ?? NO_LIMITS,
    cacheTtlMs: config.cacheTtlMs,
    cacheStaleMs: config.cacheStaleMs,
  });
  const relay = new ZkRelayService(zkCfg, {
    server: soroban.server,
    passphrase: config.networkPassphrase,
    store: new PrismaRelayStore(prisma),
    log,
  });
  const zkIndexer = zkCfg
    ? createZkEventsIndexer({ zk: zkCfg, deployLedger: facts?.deployLedger ?? null, soroban, store, log })
    : null;
  const gh = config.github;
  const reporter = gh
    ? new GithubReporter({
        store: new PrismaReportStore(prisma),
        client: new GithubClient(gh),
        deployments,
        wasmOf: async (id) => {
          const exe = (await soroban.instances([id])).get(id)?.executable;
          return exe?.type === 'wasm' ? exe.hash : null;
        },
        log,
        repo: `${gh.owner}/${gh.repo}`,
        severity: gh.severity,
        maxAgeSec: gh.maxAgeSec,
        isTestnet: config.isTestnet,
      })
    : null;
  return {
    config,
    log,
    prisma,
    store,
    deployments,
    sink,
    chain,
    zk,
    relay,
    reporter,
    // Reports run after each fleet tick, even a failed one, and before the ZK pass, whose
    // catch-up pages would otherwise use up a Worker's subrequests first; run() never throws.
    events: withZkPass(
      reporter
        ? async () => {
            try {
              await mainIndexer();
            } finally {
              await reporter.run();
            }
          }
        : mainIndexer,
      zkIndexer,
      log,
    ),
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
