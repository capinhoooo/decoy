import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { AlertInput } from '../src/alerts/rules.ts';
import type { DecodedEvent } from '../src/lib/stellar/events.ts';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { buildApp, type AppConfig } from '../src/app.ts';
import type { Deployment, DeploymentSource } from '../src/lib/deployment.ts';
import { createLogger } from '../src/lib/logger.ts';
import type {
  ChainReader,
  CommitmentView,
  FleetView,
  NotDeployedView,
  StatusView,
} from '../src/services/chain.ts';
import type {
  AlertQuery,
  AlertReader,
  Database,
  EventQuery,
  EventStore,
  StoredAlert,
  StoredEvent,
  WorkerStore,
} from '../src/services/events-store.ts';

export const contractId = (seed: number) => StrKey.encodeContract(Buffer.alloc(32, seed));
export const TRIPWIRE = contractId(1);
export const DECOY = contractId(2);
export const PROD = contractId(3);
export const HUNTER = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();

export class FakeDeployments implements DeploymentSource {
  constructor(
    public deployment: Deployment | null = null,
    public file: Record<string, unknown> | null = null,
  ) {}
  current() {
    return this.deployment;
  }
  proofs() {
    return this.file;
  }
}

