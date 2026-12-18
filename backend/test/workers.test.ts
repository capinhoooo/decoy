import { describe, expect, test } from 'bun:test';
import { Address, contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import live from './fixtures/live-events.json';
import spec from './fixtures/tripwire-spec.json';
import type { Deployment, DeploymentSource } from '../src/lib/deployment.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { KeeperKey } from '../src/lib/stellar/keeper-key.ts';
import type { Soroban, TxSigner } from '../src/lib/stellar/soroban.ts';
import { AlertSink } from '../src/alerts/sink.ts';
import { createEventsIndexer, cursorBefore, cursorLedger } from '../src/workers/events.ts';
import { Job } from '../src/workers/job.ts';
import { createKeepalive } from '../src/workers/keepalive.ts';
import { createKeeper } from '../src/workers/keeper.ts';
import { FakeDeployments, FakeStore, capturingLogger, contractId } from './helpers.ts';

const TRIPWIRE = live.tripwire;
const SPEC = new contract.Spec(spec.spec);
const silent = createLogger('silent');
const cursorAt = (ledger: number) => cursorBefore(ledger + 1);

type RawEvent = (typeof live.events)[number];

export const quietSink = () => new AlertSink(silent, null);

type Page = { events: RawEvent[]; cursor: string };

/** Chain fake: scripted getEvents pages, tripwire reads answered through the real spec. */
class FakeChain {
  requests: Record<string, unknown>[] = [];
  pages: Page[] = [];
  fleet: string[] = [];
  latest = 6_400_000;
  oldest = 6_280_000;
  reads: Record<string, (args: xdr.ScVal[]) => xdr.ScVal> = {};
  submits: { method: string; args: unknown[] }[] = [];
  failSubmit: Error | null = null;

  server = {
    getHealth: async () => ({ status: 'healthy', latestLedger: this.latest, oldestLedger: this.oldest, ledgerRetentionWindow: 120_960 }),
    getEvents: async (req: Record<string, unknown>) => {
      this.requests.push(req);
      const page = this.pages.shift() ?? { events: [], cursor: cursorAt(this.latest) };
      return { ...page, latestLedger: this.latest, oldestLedger: this.oldest };
    },
  };

  async spec() {
    return SPEC;
  }

  tagHash: string | null = 'aa'.repeat(32);

  async simulateAt(id: string, method: string, args: xdr.ScVal[] = []) {
    return { retval: await this.simulate(id, method, args), latestLedger: this.latest };
  }

  async simulate(_id: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
    if (method === 'tag_hash') {
      return this.tagHash ? xdr.ScVal.scvBytes(Buffer.from(this.tagHash, 'hex')) : xdr.ScVal.scvVoid();
    }
    if (method === 'fleet') return xdr.ScVal.scvVec(this.fleet.map((p) => new Address(p).toScVal()));
    const read = this.reads[method];
    if (!read) throw new Error(`unexpected read ${method}`);
    return read(args);
  }

  async submit(_signer: TxSigner, _id: string, method: string, args: xdr.ScVal[]) {
    if (this.failSubmit) throw this.failSubmit;
    this.submits.push({ method, args: args.map((a) => scValToNative(a)) });
    return { hash: 'ab'.repeat(32), ledger: this.latest, feeStroops: '100', feeBumped: false };
  }

  async entries() {
    return { entries: [], latestLedger: this.latest };
  }

  get soroban() {
    return this as unknown as Soroban;
  }
}

const deployed = (tripwireId = TRIPWIRE, deployLedger: number | null = 6_389_372) =>
  new FakeDeployments({ tripwireId, deployLedger, source: 'proofs' });

const synth = (n: number, ledger: number): RawEvent[] =>
  Array.from({ length: n }, (_, i) => ({
    ...live.events[1]!,
    id: `${((BigInt(ledger) << 32n) + BigInt(i + 1) * 4096n).toString().padStart(19, '0')}-0000000000`,
    ledger,
  }));

