import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
} from 'fastify';
import type { Config } from './config.ts';
import type { DeploymentSource } from './lib/deployment.ts';
import { PublicError } from './lib/errors.ts';
import type { Logger } from './lib/logger.ts';
import { healthRoutes } from './routes/health.ts';
import { v1Routes } from './routes/v1.ts';
import { zkRelayRoutes } from './routes/zk-relay.ts';
import type { ChainReader } from './services/chain.ts';
import type { AlertReader, Database, EventStore } from './services/events-store.ts';
import type { ZkReader } from './services/zk.ts';
import type { ZkRelayer } from './services/zk-relay.ts';

export type AppConfig = Pick<
  Config,
  'corsOrigins' | 'trustProxy' | 'rateLimitMax' | 'networkPassphrase' | 'isTestnet'
>;

export interface AppDeps {
  config: AppConfig;
  logger: Logger;
  chain: ChainReader;
  events: EventStore;
  alerts: AlertReader;
  db: Database;
  deployments: DeploymentSource;
  zk: ZkReader;
  relay: ZkRelayer;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    // Widened so routes see the plain Fastify logger type, not pino's generic one.
    loggerInstance: deps.logger as FastifyBaseLogger,
    trustProxy: deps.config.trustProxy.length ? deps.config.trustProxy : false,
    // Chain reads give up at 10 s; this bounds anything else that hangs.
    requestTimeout: 30_000,
    bodyLimit: 16 * 1024,
    // Request ids are generated server side; a client header is never trusted.
    requestIdHeader: false,
    // Unknown query params are rejected rather than silently dropped.
    ajv: { customOptions: { removeAdditional: false, allErrors: false } },
  });

  await app.register(helmet, {
    // JSON only API: nothing here should ever be framed or render active content.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
  });
  await app.register(cors, {
    origin: deps.config.corsOrigins,
    methods: ['GET', 'HEAD', 'POST', 'OPTIONS'],
    maxAge: 600,
  });
  await app.register(rateLimit, {
    max: deps.config.rateLimitMax,
    timeWindow: '1 minute',
    keyGenerator: rateLimitKey,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof PublicError) {
      if (error.statusCode >= 500) request.log.warn({ code: error.code }, error.message);
      return reply
        .status(error.statusCode)
        .send({ statusCode: error.statusCode, code: error.code, message: error.message });
    }
    const status = error.statusCode ?? 500;
    if (error.validation || status < 500) {
      return reply.status(status).send({
        statusCode: status,
        code: error.code ?? 'BAD_REQUEST',
        message: error.message,
      });
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply
      .status(500)
      .send({ statusCode: 500, code: 'INTERNAL', message: 'Internal Server Error' });
  });

  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_request, reply) => {
    reply.status(404).send({ statusCode: 404, code: 'NOT_FOUND', message: 'Route not found' });
  });

  await app.register(healthRoutes, { db: deps.db, deployments: deps.deployments });
  await app.register(v1Routes, {
    prefix: '/v1',
    chain: deps.chain,
    events: deps.events,
    alerts: deps.alerts,
    deployments: deps.deployments,
    zk: deps.zk,
    relay: deps.relay,
  });
  await app.register(zkRelayRoutes, { prefix: '/v1/zk/relay', relay: deps.relay });

  return app;
}

/** Fastify app over a createRuntime() result, for the Node server and Netlify. */
export function buildRuntimeApp(rt: {
  config: AppConfig;
  log: Logger;
  chain: ChainReader;
  store: EventStore & AlertReader & Database;
  deployments: DeploymentSource;
  zk: ZkReader;
  relay: ZkRelayer;
}): Promise<FastifyInstance> {
  return buildApp({
    config: rt.config,
    logger: rt.log,
    chain: rt.chain,
    events: rt.store,
    alerts: rt.store,
    db: rt.store,
    deployments: rt.deployments,
    zk: rt.zk,
    relay: rt.relay,
  });
}

/**
 * Under Bun, request.ip is undefined once the client has hung up, and the plugin's default
 * key generator then throws (ip.toLowerCase) and the request fails with a 500.
 */
export function rateLimitKey(request: { ip?: string; socket?: { remoteAddress?: string } }): string {
  return (request.ip || request.socket?.remoteAddress || 'unknown').toLowerCase();
}
