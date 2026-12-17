import type { FastifyPluginAsync } from 'fastify';
import type { DeploymentSource } from '../lib/deployment.ts';
import type { Database } from '../services/events-store.ts';

interface Opts {
  db: Database;
  deployments: DeploymentSource;
}

/** Liveness plus database reachability. RPC health is not included: an RPC outage must not restart the API. */
export const healthRoutes: FastifyPluginAsync<Opts> = async (app, { db, deployments }) => {
  app.get(
    '/health',
    {
      // Probed every 15 s by Docker; keep it out of the info-level access log.
      logLevel: 'warn',
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: {
        response: {
          '2xx': {
            type: 'object',
            properties: {
              status: { type: 'string' },
              db: { type: 'string' },
              deployed: { type: 'boolean' },
            },
          },
          '5xx': {
            type: 'object',
            properties: {
              status: { type: 'string' },
              db: { type: 'string' },
              deployed: { type: 'boolean' },
            },
          },
        },
      },
    },
    async (_request, reply) => {
      const dbOk = await db.ping();
      const body = {
        status: dbOk ? 'ok' : 'degraded',
        db: dbOk ? 'ok' : 'down',
        deployed: deployments.current() !== null,
      };
      return reply.status(dbOk ? 200 : 503).send(body);
    },
  );
};
