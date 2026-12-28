import { ConfigError, loadConfig, type Config } from './config.ts';
import { buildRuntimeApp } from './app.ts';
import { createPrisma } from './lib/prisma.ts';
import { createRuntime } from './runtime.ts';
import { Job } from './workers/job.ts';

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

const rt = createRuntime(config, { prisma: createPrisma(config.databaseUrl) });
const { log, prisma, sink, deployments } = rt;

const jobs: Job[] = [new Job('events', config.eventsIntervalSec * 1_000, rt.events, log)];
if (config.keeperEnabled) {
  jobs.push(
    new Job('keeper', config.pokeIntervalSec * 1_000, rt.keeper, log),
    // Ticks often so a low TTL is caught early; shouldBump decides whether to pay.
    new Job('keepalive', Math.min(config.keepaliveIntervalSec, 900) * 1_000, rt.keepalive, log),
  );
}

const app = await buildRuntimeApp(rt);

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
    // Public keys only.
    zkRelayer: rt.relay.accounts.relayer,
    zkFaucet: rt.relay.accounts.faucet,
  },
  d ? 'decoy backend ready' : 'decoy backend ready, tripwire not deployed yet',
);
for (const j of jobs) j.start();
