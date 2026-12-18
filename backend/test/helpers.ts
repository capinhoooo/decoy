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

export class FakeChain implements ChainReader {
  statusView: StatusView | NotDeployedView = { deployed: false, status: 'not deployed' };
  fleetView: FleetView | NotDeployedView = { deployed: false, status: 'not deployed' };
  commitmentCalls: [string, string, string][] = [];
  failWith: Error | null = null;

  async status() {
    if (this.failWith) throw this.failWith;
    return this.statusView;
  }
  async fleet() {
    if (this.failWith) throw this.failWith;
    return this.fleetView;
  }
  async commitment(hunter: string, exploit: string, salt: string): Promise<CommitmentView> {
    if (this.failWith) throw this.failWith;
    this.commitmentCalls.push([hunter, exploit, salt]);
    return { tripwire: TRIPWIRE, commitment: 'ab'.repeat(32), committedAt: 42 };
  }
}

export class FakeEvents implements EventStore, AlertReader, Database {
  rows: (StoredEvent & { tripwire: string })[] = [];
  alertRows: (StoredAlert & { tripwire: string })[] = [];
  async listAlerts(q: AlertQuery): Promise<StoredAlert[]> {
    const order = (a: StoredAlert, b: StoredAlert) => b.ledger - a.ledger || (a.id < b.id ? 1 : -1);
    const mine = this.alertRows.filter((r) => r.tripwire === q.tripwire).sort(order);
    const start = q.before ? mine.findIndex((r) => r.id === q.before) + 1 : 0;
    if (q.before && start === 0) return [];
    return mine.slice(start, start + q.limit).map(({ tripwire: _t, ...r }) => r);
  }
  up = true;
  async list(q: EventQuery): Promise<StoredEvent[]> {
    return this.rows
      .filter((r) => r.tripwire === q.tripwire)
      .filter((r) => !q.kind || r.kind === q.kind)
      .filter((r) => !q.before || r.id < q.before)
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, q.limit)
      .map(({ tripwire: _t, ...r }) => r);
  }
  async ping() {
    return this.up;
  }
}

export const testConfig: AppConfig = {
  corsOrigins: ['http://localhost:3200'],
  trustProxy: [],
  rateLimitMax: 1_000,
  networkPassphrase: 'Test SDF Network ; September 2015',
  isTestnet: true,
};

