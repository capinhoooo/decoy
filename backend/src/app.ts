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
import type { ChainReader } from './services/chain.ts';
import type { AlertReader, Database, EventStore } from './services/events-store.ts';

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
}

