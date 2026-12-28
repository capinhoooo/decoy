import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import {
  RELAY_RATE_LIMIT,
  UPLOAD_BODY_LIMIT,
  announceResponseSchema,
  claimResponseSchema,
  deployResponseSchema,
  fundResponseSchema,
  isJsonContentType,
  relayAnnounce,
  relayClaim,
  relayClaimBodySchema,
  relayDeploy,
  relayFund,
  relayFundBodySchema,
  relayHashBodySchema,
  relayUpload,
  relayUploadBodySchema,
  unsupportedMediaType,
  uploadResponseSchema,
  type HandlerDeps,
  type RelayClaimBody,
  type RelayFundBody,
  type RelayHashBody,
  type RelayUploadBody,
} from '../http/handlers.ts';
import { bodyValidatorCompiler } from '../lib/schema-lite.ts';

type Opts = Pick<HandlerDeps, 'relay'>;

async function requireJson(request: FastifyRequest, reply: FastifyReply) {
  if (!isJsonContentType(request.headers['content-type'])) {
    reply.header('cache-control', 'no-store');
    return reply.status(415).send(unsupportedMediaType());
  }
}

/** POST /v1/zk/relay/*: the anonymous-claim steps sent from the relayer key (docs/zk-anonymous-claims.md). */
export const zkRelayRoutes: FastifyPluginAsync<Opts> = async (app, deps) => {
  const common = {
    // The access log would pair the client IP with the Wasm hash and recipient a claim reveals.
    logLevel: 'warn' as const,
    config: { rateLimit: { max: RELAY_RATE_LIMIT, timeWindow: '1 minute' } },
    // The same validator as the Worker router, so a body is judged alike on both stacks.
    validatorCompiler: bodyValidatorCompiler,
    onRequest: requireJson,
  };
  const send = (reply: FastifyReply, r: { status: number; body: unknown }) => {
    reply.header('cache-control', 'no-store');
    return reply.status(r.status).send(r.body);
  };

  app.post<{ Body: RelayHashBody }>(
    '/announce',
    { ...common, schema: { body: relayHashBodySchema, response: { '2xx': announceResponseSchema } } },
    async (request, reply) => send(reply, await relayAnnounce(deps, request.body)),
  );

  app.post<{ Body: RelayUploadBody }>(
    '/upload',
    {
      ...common,
      bodyLimit: UPLOAD_BODY_LIMIT,
      schema: { body: relayUploadBodySchema, response: { '2xx': uploadResponseSchema } },
    },
    async (request, reply) => send(reply, await relayUpload(deps, request.body)),
  );

  app.post<{ Body: RelayHashBody }>(
    '/deploy',
    { ...common, schema: { body: relayHashBodySchema, response: { '2xx': deployResponseSchema } } },
    async (request, reply) => send(reply, await relayDeploy(deps, request.body)),
  );

  app.post<{ Body: RelayFundBody }>(
    '/fund',
    { ...common, schema: { body: relayFundBodySchema, response: { '2xx': fundResponseSchema } } },
    async (request, reply) => send(reply, await relayFund(deps, request.body)),
  );

  app.post<{ Body: RelayClaimBody }>(
    '/claim',
    { ...common, schema: { body: relayClaimBodySchema, response: { '2xx': claimResponseSchema } } },
    async (request, reply) => send(reply, await relayClaim(deps, request.body)),
  );
};
