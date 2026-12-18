import { describe, expect, test } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';
import { createLogger } from '../src/lib/logger.ts';
import { KeeperKey } from '../src/lib/stellar/keeper-key.ts';
import type { FundingChain } from '../src/lib/stellar/soroban.ts';

const XLM = 10_000_000n;

/** In-memory ledger with friendbot (10,000 XLM per new account) and accountMerge. */
class FakeLedger implements FundingChain {
  balances = new Map<string, bigint>();
  friendbotCalls: string[] = [];
  merges = 0;
  async accountExists(a: string) {
    return this.balances.has(a);
  }
  async nativeBalance(a: string) {
    return this.balances.get(a) ?? null;
  }
  async friendbot(a: string) {
    if (this.balances.has(a)) throw new Error('already funded');
    this.friendbotCalls.push(a);
    this.balances.set(a, 10_000n * XLM);
  }
  async mergeInto(donor: Keypair, dest: string) {
    const b = this.balances.get(donor.publicKey());
    if (b === undefined || !this.balances.has(dest)) throw new Error('no such account');
    this.balances.delete(donor.publicKey());
    this.balances.set(dest, this.balances.get(dest)! + b - 100n);
    this.merges++;
  }
}

const log = createLogger('silent');
const MIN = 1_000n * XLM;

describe('KeeperKey', () => {
  test('concurrent callers share one friendbot funding', async () => {
    const chain = new FakeLedger();
    const key = new KeeperKey(undefined, true, chain, log, MIN);
    const [a, b] = await Promise.all([key.get(), key.get()]);
    expect(a!.keypair.publicKey()).toBe(b!.keypair.publicKey());
    expect(chain.friendbotCalls).toEqual([a!.keypair.publicKey()]);
  });

  test('uses KEEPER_SECRET without funding an existing account', async () => {
    const kp = Keypair.random();
    const chain = new FakeLedger();
    chain.balances.set(kp.publicKey(), 5_000n * XLM);
    const key = new KeeperKey(kp.secret(), true, chain, log, MIN);
    expect((await key.get())!.keypair.publicKey()).toBe(kp.publicKey());
    expect(chain.friendbotCalls).toEqual([]);
  });

  test('tops up below the floor by merging fresh friendbot accounts', async () => {
    const kp = Keypair.random();
    const chain = new FakeLedger();
    chain.balances.set(kp.publicKey(), 50n * XLM);
    const signer = (await new KeeperKey(kp.secret(), true, chain, log, MIN).get())!;
    await signer.ensureFunds(1_000n);
    expect(chain.merges).toBe(1);
    expect(chain.balances.get(kp.publicKey())! > MIN).toBe(true);
  });

  test('a rent-spiked fee above one friendbot grant takes several merges', async () => {
    const kp = Keypair.random();
    const chain = new FakeLedger();
    chain.balances.set(kp.publicKey(), 2_000n * XLM);
    const signer = (await new KeeperKey(kp.secret(), true, chain, log, MIN).get())!;
    await signer.ensureFunds(25_000n * XLM);
    expect(chain.merges).toBe(3);
    expect(chain.balances.get(kp.publicKey())! >= 25_100n * XLM).toBe(true);
  });

  test('no top-up when the balance already covers floor and fee', async () => {
    const kp = Keypair.random();
    const chain = new FakeLedger();
    chain.balances.set(kp.publicKey(), 5_000n * XLM);
    const signer = (await new KeeperKey(kp.secret(), true, chain, log, MIN).get())!;
    await signer.ensureFunds(10n * XLM);
    expect(chain.merges).toBe(0);
  });

  test('off testnet: never calls friendbot and fails loudly when short', async () => {
    const kp = Keypair.random();
    const chain = new FakeLedger();
    chain.balances.set(kp.publicKey(), 10n * XLM);
    const signer = (await new KeeperKey(kp.secret(), false, chain, log, MIN).get())!;
    await expect(signer.ensureFunds(1n)).rejects.toThrow('fund it');
    expect(chain.friendbotCalls).toEqual([]);
    expect(await new KeeperKey(undefined, false, chain, log, MIN).get()).toBeNull();
    await expect(new KeeperKey(Keypair.random().secret(), false, chain, log, MIN).get()).rejects.toThrow(
      'fund it first',
    );
  });
});
