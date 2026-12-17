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

