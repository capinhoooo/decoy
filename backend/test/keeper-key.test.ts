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

