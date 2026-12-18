import { describe, expect, test } from 'bun:test';
import {
  Account,
  FeeBumpTransaction,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  rpc,
} from '@stellar/stellar-sdk';
import { createLogger } from '../src/lib/logger.ts';
import { ContractCallError } from '../src/lib/stellar/errors.ts';
import { Soroban, type TxSigner } from '../src/lib/stellar/soroban.ts';
import { TRIPWIRE } from './helpers.ts';

type SendStatus = 'PENDING' | 'DUPLICATE' | 'TRY_AGAIN_LATER' | 'ERROR';
type PollStatus = 'SUCCESS' | 'FAILED' | 'NOT_FOUND';

const okSim = (resourceFee = 5_000) => ({
  _parsed: true,
  id: '1',
  latestLedger: 100,
  events: [],
  minResourceFee: String(resourceFee),
  transactionData: new SorobanDataBuilder().setResources(1_000, 100, 100).setResourceFee(0),
  result: { auth: [], retval: undefined },
});

/** Just enough of rpc.Server for Soroban.submit, with a real sequence number. */
class FakeRpc {
  seq = 1000n;
  log: string[] = [];
  sentSeqs: bigint[] = [];
  sends: SendStatus[] = [];
  polls: PollStatus[] = [];
  sim: Record<string, unknown> = okSim();
  latestSent: Transaction | FeeBumpTransaction | null = null;

  async getAccount(pk: string) {
    this.log.push(`getAccount ${this.seq}`);
    await new Promise((r) => setTimeout(r, 5));
    return new Account(pk, this.seq.toString());
  }
  async simulateTransaction() {
    return this.sim;
  }
  async sendTransaction(tx: Transaction | FeeBumpTransaction) {
    this.latestSent = tx;
    const inner = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;
    this.sentSeqs.push(BigInt(inner.sequence));
    const status = this.sends.shift() ?? 'PENDING';
    this.log.push(`send ${status}`);
    return { status, hash: Buffer.from(inner.hash()).toString('hex'), latestLedger: 100, latestLedgerCloseTime: 0 };
  }
  async pollTransaction() {
    const status = this.polls.shift() ?? 'SUCCESS';
    this.log.push(`poll ${status}`);
    if (status === 'SUCCESS') this.seq += 1n;
    return { status, ledger: 101 };
  }
}

const kp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 8));

function setup() {
  const fake = new FakeRpc();
  const soroban = new Soroban(fake as unknown as rpc.Server, Networks.TESTNET, createLogger('silent'), 1);
  const funded: bigint[] = [];
  const signer: TxSigner = {
    keypair: kp,
    ensureFunds: async (fee) => {
      fake.log.push('ensureFunds');
      funded.push(fee);
    },
  };
  const bump = () => soroban.submit(signer, TRIPWIRE, 'bump', []);
  return { fake, soroban, signer, funded, bump };
}

