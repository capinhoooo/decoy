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
import type { VerifyView } from '../src/services/verify.ts';
import { zkNotConfigured, type NullifierView, type ZkLeavesView, type ZkNotDeployed, type ZkReader, type ZkView } from '../src/services/zk.ts';
import {
  relayNotEnabled,
  type AnnounceResult,
  type ClaimInput,
  type ClaimResult,
  type DeployResult,
  type FundResult,
  type TxView,
  type UploadResult,
  type ZkRelayer,
} from '../src/services/zk-relay.ts';
import type {
  AlertQuery,
  AlertReader,
  ChainOrderQuery,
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
  verifyView: VerifyView | NotDeployedView = { deployed: false, status: 'not deployed' };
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
  async verify() {
    if (this.failWith) throw this.failWith;
    return this.verifyView;
  }
  async commitment(hunter: string, exploit: string, salt: string): Promise<CommitmentView> {
    if (this.failWith) throw this.failWith;
    this.commitmentCalls.push([hunter, exploit, salt]);
    return { tripwire: TRIPWIRE, commitment: 'ab'.repeat(32), committedAt: 42 };
  }
}

export class FakeZk implements ZkReader {
  viewValue: ZkView | ZkNotDeployed = { deployed: false };
  spent = new Set<string>();
  nullifierCalls: string[] = [];
  failWith: Error | null = null;

  async view() {
    if (this.failWith) throw this.failWith;
    return this.viewValue;
  }
  async nullifier(hash: string): Promise<NullifierView> {
    if (this.failWith) throw this.failWith;
    this.nullifierCalls.push(hash);
    return { nullifierHash: hash, spent: this.spent.has(hash) };
  }
  leavesValue: ZkLeavesView | null = null;
  leavesCalls: [number, number][] = [];
  async leaves(from: number, limit: number): Promise<ZkLeavesView> {
    if (this.failWith) throw this.failWith;
    this.leavesCalls.push([from, limit]);
    if (!this.leavesValue) throw zkNotConfigured();
    const leaves = this.leavesValue.leaves.slice(from, from + limit);
    return { claimer: this.leavesValue.claimer, leaves, nextIndex: from + leaves.length };
  }
}

/** Records what reached the relayer; `enabled = false` answers like an API without ZK_RELAYER_SECRET. */
export class FakeRelay implements ZkRelayer {
  enabled = true;
  failWith: Error | null = null;
  pending = false;
  calls: [string, unknown][] = [];
  private step<T>(name: string, arg: unknown, out: T): T {
    if (!this.enabled) throw relayNotEnabled();
    if (this.failWith) throw this.failWith;
    this.calls.push([name, arg]);
    return out;
  }
  private sent() {
    return this.pending
      ? { status: 'PENDING' as const, txHash: 'ab'.repeat(32), ledger: null }
      : { status: 'SUCCESS' as const, txHash: 'ab'.repeat(32), ledger: 100 };
  }
  async announce(wasmHash: string): Promise<AnnounceResult> {
    return this.step('announce', wasmHash, { ...this.sent(), exploit: contractId(40) });
  }
  async upload(wasm: Uint8Array): Promise<UploadResult> {
    return this.step('upload', wasm.length, { ...this.sent(), wasmHash: 'cd'.repeat(32) });
  }
  async deploy(wasmHash: string): Promise<DeployResult> {
    return this.step('deploy', wasmHash, { ...this.sent(), exploit: contractId(40) });
  }
  async fund(exploit: string): Promise<FundResult> {
    return this.step('fund', exploit, {
      status: this.sent().status,
      exploit,
      txHashes: [this.sent().txHash],
      transfers: [{ ...this.sent(), token: contractId(41), amount: '10000000000' }],
    });
  }
  async claim(input: ClaimInput): Promise<ClaimResult> {
    return this.step('claim', input, { ...this.sent(), envelopeBytes: 10_328 });
  }
  async tx(hash: string): Promise<TxView> {
    return this.step('tx', hash, { txHash: hash, status: 'SUCCESS', ledger: 100 });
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
  async chainOrder(q: ChainOrderQuery): Promise<StoredEvent[]> {
    return this.rows
      .filter((r) => r.tripwire === q.tripwire && r.kind === q.kind)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(q.offset, q.offset + q.limit)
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

export async function makeApp(overrides: {
  chain?: FakeChain;
  events?: FakeEvents;
  deployments?: FakeDeployments;
  zk?: FakeZk;
  relay?: FakeRelay;
  config?: Partial<AppConfig>;
} = {}) {
  const chain = overrides.chain ?? new FakeChain();
  const zk = overrides.zk ?? new FakeZk();
  const events = overrides.events ?? new FakeEvents();
  const deployments = overrides.deployments ?? new FakeDeployments();
  const relay = overrides.relay ?? new FakeRelay();
  const app: FastifyInstance = await buildApp({
    config: { ...testConfig, ...overrides.config },
    logger: createLogger('silent'),
    chain,
    events,
    alerts: events,
    db: events,
    deployments,
    zk,
    relay,
  });
  await app.ready();
  return { app, chain, events, deployments, zk, relay };
}

/** pino logger that keeps every line, for asserting on alerts. */
export function capturingLogger() {
  const lines: Record<string, unknown>[] = [];
  const stream = { write: (s: string) => void lines.push(JSON.parse(s)) };
  return { log: pino({ level: 'debug' }, stream), lines };
}

/** In-memory WorkerStore with the same idempotency as the Postgres primary keys. */
export class FakeStore implements WorkerStore {
  cursors = new Map<string, { value: string; ledger: number; updatedAt: Date }>();
  appended: DecodedEvent[] = [];
  events = new Map<string, DecodedEvent>();
  alerts = new Map<string, AlertInput>();
  async cursor(id: string) {
    return this.cursors.get(id) ?? null;
  }
  async setCursor(id: string, value: string, ledger: number) {
    this.cursors.set(id, { value, ledger, updatedAt: new Date() });
  }
  async append(events: DecodedEvent[], cursorId: string, cursor: string, ledger: number, alerts: AlertInput[] = []) {
    this.appended.push(...events);
    for (const e of events) if (!this.events.has(`${e.tripwire}|${e.id}`)) this.events.set(`${e.tripwire}|${e.id}`, e);
    const fresh = await this.recordAlerts(alerts);
    await this.setCursor(cursorId, cursor, ledger);
    return fresh;
  }
  async recordAlerts(alerts: AlertInput[]) {
    const fresh = alerts.filter((a) => !this.alerts.has(a.id));
    for (const a of fresh) this.alerts.set(a.id, a);
    return fresh;
  }
  async countEvents(tripwire: string, kinds: string[], from: number, to: number) {
    return [...this.events.values()].filter(
      (e) => e.tripwire === tripwire && kinds.includes(e.kind) && e.ledger > from && e.ledger <= to,
    ).length;
  }
  async eventsOf(tripwire: string, limit: number) {
    return [...this.events.values()]
      .filter((e) => e.tripwire === tripwire)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, limit);
  }
}

