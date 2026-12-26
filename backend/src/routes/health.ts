import type { FastifyPluginAsync } from 'fastify';
import { health, healthResponseSchema, type HandlerDeps } from '../http/handlers.ts';

type Opts = Pick<HandlerDeps, 'db' | 'deployments'>;

export const healthRoutes: FastifyPluginAsync<Opts> = async (app, deps) => {
  app.get(
    '/health',
    {
      // Probed every 15 s by Docker; keep it out of the info-level access log.
      logLevel: 'warn',
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
      schema: { response: { '2xx': healthResponseSchema, '5xx': healthResponseSchema } },
    },
    async (_request, reply) => {
      const r = await health(deps);
      return reply.status(r.status).send(r.body);
    },
  );
};
