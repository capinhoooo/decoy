// Route logic shared by the Fastify server (Docker, Netlify) and the Cloudflare Worker router.
import { StrKey } from '@stellar/stellar-sdk';
import type { DeploymentSource } from '../lib/deployment.ts';
import { PublicError } from '../lib/errors.ts';
import { POOL_ERRORS, TRIP_ERRORS } from '../lib/stellar/errors.ts';
import type { ChainReader } from '../services/chain.ts';
import type { AlertReader, Database, EventStore } from '../services/events-store.ts';
import { ZK_LEAVES_MAX, type ZkReader } from '../services/zk.ts';

export interface HandlerDeps {
  chain: ChainReader;
  events: EventStore;
  alerts: AlertReader;
  db: Database;
  deployments: DeploymentSource;
  zk: ZkReader;
}

// Shape checks run in the schema validator; checksums are verified in the handler with StrKey.
const STRKEY_ACCOUNT_OR_CONTRACT = '^[GC][A-Z2-7]{55}$';
const STRKEY_CONTRACT = '^C[A-Z2-7]{55}$';
const EVENT_ID = '^[0-9]{19}-[0-9]{10}$';
// <tripwire>:<monitor id>:<event id | ledger[:hash]>, as built in alerts/rules.ts.
const ALERT_ID = '^C[A-Z2-7]{55}:[A-Za-z0-9.]{1,32}:[0-9a-z:-]{1,120}$';

export interface EventsQuery {
  kind?: string;
  limit: number;
  before?: string;
}

export interface AlertsQuery {
  limit: number;
  before?: string;
}

export interface CommitmentQuery {
  hunter: string;
  exploit: string;
  salt: string;
}

export const eventsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,31}$' },
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    before: { type: 'string', pattern: EVENT_ID },
  },
} as const;

export const alertsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    before: { type: 'string', pattern: ALERT_ID },
  },
} as const;

export const commitmentQuerySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['hunter', 'exploit', 'salt'],
  properties: {
    hunter: { type: 'string', pattern: STRKEY_ACCOUNT_OR_CONTRACT },
    exploit: { type: 'string', pattern: STRKEY_CONTRACT },
    salt: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
  },
} as const;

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

export const healthResponseSchema = {
  type: 'object',
  properties: {
    status: { type: 'string' },
    db: { type: 'string' },
    deployed: { type: 'boolean' },
  },
} as const;

export const eventsResponseSchema = {
  type: 'object',
  properties: {
    deployed: { type: 'boolean' },
    tripwire: { type: ['string', 'null'] },
    events: { type: 'array', items: eventSchema },
    next: { type: ['string', 'null'] },
  },
} as const;

export const alertsResponseSchema = {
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
} as const;

export const commitmentResponseSchema = {
  type: 'object',
  properties: {
    tripwire: { type: 'string' },
    commitment: { type: 'string' },
    committedAt: { type: ['integer', 'null'] },
  },
} as const;

export interface NullifierParams {
  hash: string;
}

// Lowercase only: the API contract has one spelling per nullifier, so caches and clients agree.
export const nullifierParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['hash'],
  properties: {
    hash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  },
} as const;

export interface LeavesQuery {
  from: number;
  limit: number;
}

export const leavesQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    from: { type: 'integer', minimum: 0, maximum: 1_048_576, default: 0 },
    limit: { type: 'integer', minimum: 1, maximum: ZK_LEAVES_MAX, default: ZK_LEAVES_MAX },
  },
} as const;

export const leavesResponseSchema = {
  type: 'object',
  properties: {
    claimer: { type: 'string' },
    leaves: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer' },
          leaf: { type: 'string' },
          root: { type: 'string' },
          ledger: { type: 'integer' },
          txHash: { type: 'string' },
        },
      },
    },
    nextIndex: { type: 'integer' },
  },
} as const;

const nullable = (type: string) => ({ type: [type, 'null'] });

export const zkResponseSchema = {
  type: 'object',
  properties: {
    deployed: { type: 'boolean' },
    network: { type: 'string' },
    claimer: { type: 'string' },
    tripwire: { type: 'string' },
    decoy: nullable('string'),
    production: { type: 'array', items: { type: 'string' } },
    status: {
      type: 'object',
      properties: {
        state: { type: 'string' },
        reason: nullable('string'),
        by: nullable('string'),
        ledger: nullable('integer'),
      },
    },
    versions: { type: 'array', items: { type: 'integer' } },
    tree: {
      type: 'object',
      properties: {
        depth: { type: 'integer' },
        nextIndex: { type: 'integer' },
        latestRoot: nullable('string'),
      },
    },
    events: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          kind: { type: 'string' },
          data: {},
          ledger: { type: 'integer' },
          txHash: { type: 'string' },
          ts: { type: 'string' },
        },
      },
    },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          txHash: { type: 'string' },
          nullifierHash: { type: 'string' },
          recipient: { type: 'string' },
          wasmHash: { type: 'string' },
          ledger: { type: 'integer' },
          ts: { type: 'string' },
          spent: { type: 'boolean' },
        },
      },
    },
    limits: {
      type: 'object',
      properties: {
        claimInstructions: nullable('integer'),
        instructionLimit: { type: 'integer' },
        envelopeBytes: nullable('integer'),
        feeChargedStroops: nullable('string'),
      },
    },
  },
} as const;

export const nullifierResponseSchema = {
  type: 'object',
  properties: {
    nullifierHash: { type: 'string' },
    spent: { type: 'boolean' },
  },
} as const;

const badRequest = (message: string) => new PublicError(400, 'BAD_REQUEST', message);

/** Liveness plus database reachability. RPC health is not included: an RPC outage must not restart the API. */
export async function health(d: Pick<HandlerDeps, 'db' | 'deployments'>) {
  const dbOk = await d.db.ping();
  return {
    status: dbOk ? 200 : 503,
    body: {
      status: dbOk ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'down',
      deployed: d.deployments.current() !== null,
    },
  };
}

export async function listEvents(d: Pick<HandlerDeps, 'events' | 'deployments'>, q: EventsQuery) {
  const dep = d.deployments.current();
  if (!dep) return { deployed: false, tripwire: null, events: [], next: null };
  const list = await d.events.list({ tripwire: dep.tripwireId, kind: q.kind, limit: q.limit, before: q.before });
  const next = list.length === q.limit ? (list[list.length - 1]?.id ?? null) : null;
  return { deployed: true, tripwire: dep.tripwireId, events: list, next };
}

export async function listAlerts(d: Pick<HandlerDeps, 'alerts' | 'deployments'>, q: AlertsQuery) {
  const dep = d.deployments.current();
  if (!dep) return { deployed: false, tripwire: null, alerts: [], next: null };
  const list = await d.alerts.listAlerts({ tripwire: dep.tripwireId, limit: q.limit, before: q.before });
  const next = list.length === q.limit ? (list[list.length - 1]?.id ?? null) : null;
  return { deployed: true, tripwire: dep.tripwireId, alerts: list, next };
}

// Codes overlap across contracts (2 to 5), so callers must pick the map by callee.
export const errorCodes = () => ({ tripwire: TRIP_ERRORS, pool: POOL_ERRORS });

export function proofs(d: Pick<HandlerDeps, 'deployments'>) {
  const p = d.deployments.proofs();
  if (!p) throw new PublicError(404, 'NOT_DEPLOYED', 'proofs/testnet.json not found: run the demo first');
  return p;
}

export function commitment(d: Pick<HandlerDeps, 'chain'>, q: CommitmentQuery) {
  if (!StrKey.isValidEd25519PublicKey(q.hunter) && !StrKey.isValidContract(q.hunter)) {
    throw badRequest('hunter must be a valid G... account or C... contract address');
  }
  if (!StrKey.isValidContract(q.exploit)) throw badRequest('exploit must be a valid C... contract address');
  return d.chain.commitment(q.hunter, q.exploit, q.salt.toLowerCase());
}

export function zkView(d: Pick<HandlerDeps, 'zk'>) {
  return d.zk.view();
}

/** The schema already enforced the shape; this guards callers that skip it. */
export function zkNullifier(d: Pick<HandlerDeps, 'zk'>, p: NullifierParams) {
  if (!/^[0-9a-f]{64}$/.test(p.hash)) throw badRequest('nullifier hash must be 64 lowercase hex characters');
  return d.zk.nullifier(p.hash);
}

/** Untrusted by design: clients recompute the root and compare it with the claimer's. */
export function zkLeaves(d: Pick<HandlerDeps, 'zk'>, q: LeavesQuery) {
  return d.zk.leaves(q.from, q.limit);
}
