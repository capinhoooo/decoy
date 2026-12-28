import type { FastifyPluginAsync } from 'fastify';
import {
  alertsQuerySchema,
  alertsResponseSchema,
  commitment,
  commitmentQuerySchema,
  commitmentResponseSchema,
  errorCodes,
  leavesQuerySchema,
  leavesResponseSchema,
  eventsQuerySchema,
  eventsResponseSchema,
  listAlerts,
  listEvents,
  nullifierParamsSchema,
  nullifierResponseSchema,
  proofs,
  txParamsSchema,
  txResponseSchema,
  zkTx,
  zkLeaves,
  zkNullifier,
  zkResponseSchema,
  zkView,
  type AlertsQuery,
  type CommitmentQuery,
  type EventsQuery,
  type HandlerDeps,
  type LeavesQuery,
  type NullifierParams,
  type TxParams,
} from '../http/handlers.ts';

type Opts = Omit<HandlerDeps, 'db'>;

export const v1Routes: FastifyPluginAsync<Opts> = async (app, deps) => {
  app.get('/status', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return deps.chain.status();
  });

  app.get('/fleet', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return deps.chain.fleet();
  });

  app.get<{ Querystring: EventsQuery }>(
    '/events',
    { schema: { querystring: eventsQuerySchema, response: { 200: eventsResponseSchema } } },
    async (request) => listEvents(deps, request.query),
  );

  app.get<{ Querystring: AlertsQuery }>(
    '/alerts',
    { schema: { querystring: alertsQuerySchema, response: { 200: alertsResponseSchema } } },
    async (request) => listAlerts(deps, request.query),
  );

  app.get('/errors', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=3600');
    return errorCodes();
  });

  app.get('/verify', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return deps.chain.verify();
  });

  app.get('/proofs', async (_request, reply) => {
    const p = proofs(deps);
    reply.header('cache-control', 'public, max-age=5');
    return p;
  });

  app.get<{ Querystring: CommitmentQuery }>(
    '/commitment',
    {
      // Each call costs two simulations on the public RPC.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { querystring: commitmentQuerySchema, response: { 200: commitmentResponseSchema } },
    },
    async (request) => commitment(deps, request.query),
  );

  app.get('/zk', { schema: { response: { 200: zkResponseSchema } } }, async (_request, reply) => {
    const view = await zkView(deps);
    reply.header('cache-control', 'public, max-age=5');
    return view;
  });

  app.get<{ Querystring: LeavesQuery }>(
    '/zk/leaves',
    { schema: { querystring: leavesQuerySchema, response: { 200: leavesResponseSchema } } },
    async (request, reply) => {
      const view = await zkLeaves(deps, request.query);
      reply.header('cache-control', 'public, max-age=5');
      return view;
    },
  );

  app.get<{ Params: NullifierParams }>(
    '/zk/nullifier/:hash',
    {
      // The access log would pair the client IP with a hash a later claim reveals.
      logLevel: 'warn',
      // Each uncached hash costs one simulation on the public RPC.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { params: nullifierParamsSchema, response: { 200: nullifierResponseSchema } },
    },
    async (request, reply) => {
      const view = await zkNullifier(deps, request.params);
      reply.header('cache-control', 'public, max-age=5');
      return view;
    },
  );

  app.get<{ Params: TxParams }>(
    '/zk/tx/:hash',
    {
      // Like the nullifier route: an IP next to a claim's tx hash would link them.
      logLevel: 'warn',
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: { params: txParamsSchema, response: { 200: txResponseSchema } },
    },
    async (request, reply) => {
      const view = await zkTx(deps, request.params);
      reply.header('cache-control', 'no-store');
      return view;
    },
  );
};
