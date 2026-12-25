import { StrKey } from '@stellar/stellar-sdk';
import type { FastifyPluginAsync } from 'fastify';
import type { DeploymentSource } from '../lib/deployment.ts';
import { PublicError } from '../lib/errors.ts';
import { POOL_ERRORS, TRIP_ERRORS } from '../lib/stellar/errors.ts';
import type { ChainReader } from '../services/chain.ts';
import type { AlertReader, EventStore } from '../services/events-store.ts';

interface Opts {
  chain: ChainReader;
  events: EventStore;
  alerts: AlertReader;
  deployments: DeploymentSource;
}

// Shape checks run in Ajv; checksums are verified in the handler with StrKey.
const STRKEY_ACCOUNT_OR_CONTRACT = '^[GC][A-Z2-7]{55}$';
const STRKEY_CONTRACT = '^C[A-Z2-7]{55}$';
const EVENT_ID = '^[0-9]{19}-[0-9]{10}$';
// <tripwire>:<monitor id>:<event id | ledger[:hash]>, as built in alerts/rules.ts.
const ALERT_ID = '^C[A-Z2-7]{55}:[A-Za-z0-9.]{1,32}:[0-9a-z:-]{1,120}$';

interface EventsQuery {
  kind?: string;
  limit: number;
  before?: string;
}

interface AlertsQuery {
  limit: number;
  before?: string;
}

interface CommitmentQuery {
  hunter: string;
  exploit: string;
  salt: string;
}

const badRequest = (message: string) => new PublicError(400, 'BAD_REQUEST', message);

const eventSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    contract: { type: 'string' },
    kind: { type: 'string' },
    data: {},
    ledger: { type: 'integer' },
    txHash: { type: 'string' },
    ts: { type: 'string' },
  },
} as const;

export const v1Routes: FastifyPluginAsync<Opts> = async (app, { chain, events, alerts, deployments }) => {
  app.get('/status', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return chain.status();
  });

  app.get('/fleet', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return chain.fleet();
  });

  app.get<{ Querystring: EventsQuery }>(
    '/events',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,31}$' },
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            before: { type: 'string', pattern: EVENT_ID },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              deployed: { type: 'boolean' },
              tripwire: { type: ['string', 'null'] },
              events: { type: 'array', items: eventSchema },
              next: { type: ['string', 'null'] },
            },
          },
        },
      },
    },
    async (request) => {
      const d = deployments.current();
      if (!d) return { deployed: false, tripwire: null, events: [], next: null };
      const { kind, limit, before } = request.query;
      const list = await events.list({ tripwire: d.tripwireId, kind, limit, before });
      const next = list.length === limit ? (list[list.length - 1]?.id ?? null) : null;
      return { deployed: true, tripwire: d.tripwireId, events: list, next };
    },
  );

  app.get<{ Querystring: AlertsQuery }>(
    '/alerts',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
            before: { type: 'string', pattern: ALERT_ID },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              deployed: { type: 'boolean' },
              tripwire: { type: ['string', 'null'] },
              alerts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    monitorId: { type: 'string' },
                    severity: { type: 'string' },
                    eventId: { type: ['string', 'null'] },
                    ledger: { type: 'integer' },
                    data: {},
                    createdAt: { type: 'string' },
                  },
                },
              },
              next: { type: ['string', 'null'] },
            },
          },
        },
      },
    },
    async (request) => {
      const d = deployments.current();
      if (!d) return { deployed: false, tripwire: null, alerts: [], next: null };
      const { limit, before } = request.query;
      const list = await alerts.listAlerts({ tripwire: d.tripwireId, limit, before });
      const next = list.length === limit ? (list[list.length - 1]?.id ?? null) : null;
      return { deployed: true, tripwire: d.tripwireId, alerts: list, next };
    },
  );

  // Codes overlap across contracts (2 to 5), so callers must pick the map by callee.
  app.get('/errors', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=3600');
    return { tripwire: TRIP_ERRORS, pool: POOL_ERRORS };
  });

  app.get('/verify', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=5');
    return chain.verify();
  });

  app.get('/proofs', async (_request, reply) => {
    const proofs = deployments.proofs();
    if (!proofs) {
      throw new PublicError(404, 'NOT_DEPLOYED', 'proofs/testnet.json not found: run the demo first');
    }
    reply.header('cache-control', 'public, max-age=5');
    return proofs;
  });

  app.get<{ Querystring: CommitmentQuery }>(
    '/commitment',
    {
      // Each call costs two simulations on the public RPC.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          required: ['hunter', 'exploit', 'salt'],
          properties: {
            hunter: { type: 'string', pattern: STRKEY_ACCOUNT_OR_CONTRACT },
            exploit: { type: 'string', pattern: STRKEY_CONTRACT },
            salt: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              tripwire: { type: 'string' },
              commitment: { type: 'string' },
              committedAt: { type: ['integer', 'null'] },
            },
          },
        },
      },
    },
    async (request) => {
      const { hunter, exploit, salt } = request.query;
      if (!StrKey.isValidEd25519PublicKey(hunter) && !StrKey.isValidContract(hunter)) {
        throw badRequest('hunter must be a valid G... account or C... contract address');
      }
      if (!StrKey.isValidContract(exploit)) {
        throw badRequest('exploit must be a valid C... contract address');
      }
      return chain.commitment(hunter, exploit, salt.toLowerCase());
    },
  );
};
