// Route logic shared by the Fastify server (Docker, Netlify) and the Cloudflare Worker router.
import { StrKey } from '@stellar/stellar-sdk';
import type { DeploymentSource } from '../lib/deployment.ts';
import { PublicError } from '../lib/errors.ts';
import { POOL_ERRORS, TRIP_ERRORS } from '../lib/stellar/errors.ts';
import type { ChainReader } from '../services/chain.ts';
import type { AlertReader, Database, EventStore } from '../services/events-store.ts';
import { ZK_LEAVES_MAX, type ZkReader } from '../services/zk.ts';
import { MAX_WASM_BYTES, PROOF_BYTES, type RelayTx, type ZkRelayer } from '../services/zk-relay.ts';

export interface HandlerDeps {
  chain: ChainReader;
  events: EventStore;
  alerts: AlertReader;
  db: Database;
  deployments: DeploymentSource;
  zk: ZkReader;
  relay: ZkRelayer;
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

/** Per client per minute on each relay route: every call can cost the relayer a fee. */
export const RELAY_RATE_LIMIT = 6;
/** Fastify's default limit is 16 KiB; the upload carries up to 64 KiB of Wasm as base64. */
export const UPLOAD_BODY_LIMIT = 96 * 1024;

const HASH = '^[0-9a-f]{64}$';
const BASE64 = '^[A-Za-z0-9+/]*={0,2}$';
const b64Len = (bytes: number) => Math.ceil(bytes / 3) * 4;

export interface RelayHashBody {
  wasmHash: string;
}
export interface RelayUploadBody {
  wasm: string;
}
export interface RelayFundBody {
  exploit: string;
}
export interface RelayClaimBody {
  proof: string;
  publicInputs: string | string[];
  recipient: string;
  wasmHash: string;
}
export interface TxParams {
  hash: string;
}

const body = (required: string[], properties: Record<string, object>) =>
  ({ type: 'object', additionalProperties: false, required, properties }) as const;

export const relayHashBodySchema = body(['wasmHash'], { wasmHash: { type: 'string', pattern: HASH } });

export const relayUploadBodySchema = body(['wasm'], {
  wasm: { type: 'string', minLength: 12, maxLength: b64Len(MAX_WASM_BYTES), pattern: BASE64 },
});

export const relayFundBodySchema = body(['exploit'], { exploit: { type: 'string', pattern: STRKEY_CONTRACT } });

// One hex string of 192 bytes, or the 6 fields as bb.js returns them ("0x" + 64 hex each).
export const relayClaimBodySchema = body(['proof', 'publicInputs', 'recipient', 'wasmHash'], {
  proof: { type: 'string', minLength: b64Len(PROOF_BYTES), maxLength: b64Len(PROOF_BYTES), pattern: BASE64 },
  publicInputs: {
    anyOf: [
      { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{384}$' },
      { type: 'array', minItems: 6, maxItems: 6, items: { type: 'string', pattern: '^(0x)?[0-9a-fA-F]{64}$' } },
    ],
  },
  recipient: { type: 'string', pattern: STRKEY_ACCOUNT_OR_CONTRACT },
  wasmHash: { type: 'string', pattern: HASH },
});

export const txParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['hash'],
  properties: { hash: { type: 'string', pattern: HASH } },
} as const;

const relayTxProps = {
  status: { type: 'string' },
  txHash: nullable('string'),
  ledger: nullable('integer'),
} as const;

const obj = (properties: Record<string, object>) => ({ type: 'object', properties }) as const;

export const announceResponseSchema = obj({ ...relayTxProps, exploit: { type: 'string' } });
export const uploadResponseSchema = obj({ ...relayTxProps, wasmHash: { type: 'string' } });
export const deployResponseSchema = obj({ ...relayTxProps, exploit: { type: 'string' } });
export const claimResponseSchema = obj({ ...relayTxProps, envelopeBytes: { type: 'integer' } });
export const fundResponseSchema = obj({
  status: { type: 'string' },
  exploit: { type: 'string' },
  txHashes: { type: 'array', items: { type: 'string' } },
  transfers: {
    type: 'array',
    items: obj({ ...relayTxProps, token: { type: 'string' }, amount: { type: 'string' } }),
  },
});
export const txResponseSchema = obj({ txHash: { type: 'string' }, status: { type: 'string' }, ledger: nullable('integer') });

/** application/json, with or without parameters; anything else is refused before the body is read. */
export function isJsonContentType(v: string | null | undefined): boolean {
  return (v ?? '').split(';')[0]!.trim().toLowerCase() === 'application/json';
}

export const unsupportedMediaType = () => ({
  statusCode: 415,
  code: 'UNSUPPORTED_MEDIA_TYPE',
  message: 'Content-Type must be application/json',
});

/** 202 while the tx is still in flight, so clients know to poll GET /v1/zk/tx/:hash. */
const accepted = <T extends { status: string }>(r: T) => ({ status: r.status === 'PENDING' ? 202 : 200, body: r });

function strictBase64(v: string, name: string): Uint8Array {
  const b = Buffer.from(v, 'base64');
  if (b.toString('base64') !== v) throw badRequest(`${name} must be padded standard base64`);
  return b;
}

export function parsePublicInputs(v: string | string[]): Uint8Array {
  const strip = (x: string) => (x.startsWith('0x') ? x.slice(2) : x).toLowerCase();
  const joined = Array.isArray(v) ? v.map(strip).join('') : strip(v);
  if (!/^[0-9a-f]{384}$/.test(joined)) throw badRequest('publicInputs must be 6 field elements of 32 bytes');
  return Buffer.from(joined, 'hex');
}

export async function relayAnnounce(d: Pick<HandlerDeps, 'relay'>, b: RelayHashBody) {
  return accepted(await d.relay.announce(b.wasmHash));
}

export async function relayUpload(d: Pick<HandlerDeps, 'relay'>, b: RelayUploadBody) {
  return accepted(await d.relay.upload(strictBase64(b.wasm, 'wasm')));
}

export async function relayDeploy(d: Pick<HandlerDeps, 'relay'>, b: RelayHashBody) {
  return accepted(await d.relay.deploy(b.wasmHash));
}

export async function relayFund(d: Pick<HandlerDeps, 'relay'>, b: RelayFundBody) {
  if (!StrKey.isValidContract(b.exploit)) throw badRequest('exploit must be a valid C... contract address');
  return accepted(await d.relay.fund(b.exploit));
}

export async function relayClaim(d: Pick<HandlerDeps, 'relay'>, b: RelayClaimBody) {
  if (!StrKey.isValidEd25519PublicKey(b.recipient) && !StrKey.isValidContract(b.recipient)) {
    throw badRequest('recipient must be a valid G... account or C... contract address');
  }
  const proof = strictBase64(b.proof, 'proof');
  if (proof.length !== PROOF_BYTES) throw badRequest(`proof must be ${PROOF_BYTES} bytes`);
  const publicInputs = parsePublicInputs(b.publicInputs);
  return accepted<RelayTx & { envelopeBytes: number }>(
    await d.relay.claim({ proof, publicInputs, recipient: b.recipient, wasmHash: b.wasmHash }),
  );
}

/** The schema already enforced the shape; this guards callers that skip it. */
export function zkTx(d: Pick<HandlerDeps, 'relay'>, p: TxParams) {
  if (!/^[0-9a-f]{64}$/.test(p.hash)) throw badRequest('tx hash must be 64 lowercase hex characters');
  return d.relay.tx(p.hash);
}
