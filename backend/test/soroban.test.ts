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

describe('Soroban.submit', () => {
  test('happy path: funds first, sends seq+1, reports the fee', async () => {
    const { fake, funded, bump } = setup();
    const res = await bump();
    expect(res).toMatchObject({ ledger: 101, feeStroops: '5100', feeBumped: false });
    expect(fake.sentSeqs).toEqual([1001n]);
    expect(funded).toEqual([5_100n]);
    expect(fake.log).toEqual(['getAccount 1000', 'ensureFunds', 'send PENDING', 'poll SUCCESS']);
  });

  test('concurrent writes are serialized: each reads the account after the last one landed', async () => {
    const { fake, bump } = setup();
    await Promise.all([bump(), bump(), bump()]);
    expect(fake.sentSeqs).toEqual([1001n, 1002n, 1003n]);
    expect(fake.log.filter((l) => l.startsWith('getAccount'))).toEqual([
      'getAccount 1000',
      'getAccount 1001',
      'getAccount 1002',
    ]);
  });

  test('a failed write does not wedge the queue', async () => {
    const { fake, bump } = setup();
    fake.sends = ['ERROR'];
    const results = await Promise.allSettled([bump(), bump()]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  });

  test('TRY_AGAIN_LATER resends the same signed envelope', async () => {
    const { fake, bump } = setup();
    fake.sends = ['TRY_AGAIN_LATER', 'TRY_AGAIN_LATER', 'PENDING'];
    await bump();
    expect(fake.log.filter((l) => l.startsWith('send'))).toEqual([
      'send TRY_AGAIN_LATER',
      'send TRY_AGAIN_LATER',
      'send PENDING',
    ]);
    expect(new Set(fake.sentSeqs)).toEqual(new Set([1001n]));
  });

  test('DUPLICATE is treated as in flight and polled by hash', async () => {
    const { fake, bump } = setup();
    fake.sends = ['DUPLICATE'];
    await expect(bump()).resolves.toMatchObject({ ledger: 101 });
  });

  test('persistent TRY_AGAIN_LATER and ERROR reject with a ContractCallError', async () => {
    const a = setup();
    a.fake.sends = ['TRY_AGAIN_LATER', 'TRY_AGAIN_LATER', 'TRY_AGAIN_LATER', 'TRY_AGAIN_LATER'];
    await expect(a.bump()).rejects.toBeInstanceOf(ContractCallError);
    const b = setup();
    b.fake.sends = ['ERROR'];
    await expect(b.bump()).rejects.toThrow('send ERROR');
  });

  test('NOT_FOUND after polling past the time bound is a failure', async () => {
    const { fake, bump } = setup();
    fake.polls = ['NOT_FOUND'];
    await expect(bump()).rejects.toThrow('time bound has passed');
  });

  test('FAILED on chain rejects', async () => {
    const { fake, bump } = setup();
    fake.polls = ['FAILED'];
    await expect(bump()).rejects.toThrow('failed');
  });

  test('a simulation error names the contract error and sends nothing', async () => {
    const { fake, bump } = setup();
    fake.sim = { _parsed: true, id: '1', latestLedger: 100, events: [], error: 'HostError: Error(Contract, #7)' };
    const err = await bump().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ContractCallError);
    expect((err as ContractCallError).contractError).toBe('NoBreach');
    expect(fake.sentSeqs).toEqual([]);
  });

  test('a simulation that needs a restore is refused before funding', async () => {
    const { fake, funded, bump } = setup();
    fake.sim = { ...okSim(), restorePreamble: { minResourceFee: '1', transactionData: new SorobanDataBuilder() } };
    await expect(bump()).rejects.toThrow('restore');
    expect(funded).toEqual([]);
  });

  test('the tx time bound starts after a slow top-up', async () => {
    const { fake, signer, soroban } = setup();
    let fundedAt = 0;
    signer.ensureFunds = async () => {
      await new Promise((r) => setTimeout(r, 1_100));
      fundedAt = Math.floor(Date.now() / 1000);
    };
    await soroban.submit(signer, TRIPWIRE, 'bump', []);
    const maxTime = Number((fake.latestSent as Transaction).timeBounds!.maxTime);
    expect(maxTime).toBeGreaterThanOrEqual(fundedAt + 29);
  });

  test('a fee above uint32 goes out as a fee bump', async () => {
    const { fake, bump } = setup();
    fake.sim = okSim(5_000_000_000);
    await expect(bump()).resolves.toMatchObject({ feeBumped: true, feeStroops: '5000000200' });
    expect(fake.latestSent).toBeInstanceOf(FeeBumpTransaction);
    expect(fake.sentSeqs).toEqual([1001n]);
  });
});

describe('Soroban.spec', () => {
  test('a spec load that never settles (its request ended) does not block the next caller', async () => {
    const { spyOn } = await import('bun:test');
    const { contract } = await import('@stellar/stellar-sdk');
    const fake = { calls: 0 } as { calls: number; getContractWasmByContractId?: () => Promise<Buffer> };
    fake.getContractWasmByContractId = () =>
      fake.calls++ === 0 ? new Promise<Buffer>(() => {}) : Promise.resolve(Buffer.from([0]));
    const parsed = {} as InstanceType<typeof contract.Spec>;
    const fromWasm = spyOn(contract.Spec, 'fromWasm').mockReturnValue(parsed);
    try {
      const s = new Soroban(fake as unknown as rpc.Server, Networks.TESTNET, createLogger('silent'), 1);
      void s.spec(TRIPWIRE);
      const next = await Promise.race([s.spec(TRIPWIRE), Bun.sleep(300).then(() => 'hung')]);
      expect(next).toBe(parsed);
      expect(await s.spec(TRIPWIRE)).toBe(parsed);
      expect(fake.calls).toBe(2);
    } finally {
      fromWasm.mockRestore();
    }
  });
});
