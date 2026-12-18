import { describe, expect, test } from 'bun:test';
import {
  Account,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  rpc,
} from '@stellar/stellar-sdk';
import { UINT32_MAX, feeFor, signAssembled } from '../src/lib/stellar/soroban.ts';
import { tagKey } from '../src/lib/stellar/ttl.ts';
import { DAY_LEDGERS, shouldBump } from '../src/workers/keepalive.ts';
import { TRIPWIRE } from './helpers.ts';

const kp = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 4));

function setup(resourceFee: bigint) {
  const raw = new TransactionBuilder(new Account(kp.publicKey(), '41'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(TRIPWIRE).call('bump'))
    .setTimeout(60)
    .build();
  const data = new SorobanDataBuilder().setResources(1_000_000, 2_000, 3_000).setResourceFee(0);
  const sim = {
    id: '1',
    latestLedger: 1,
    events: [],
    _parsed: true,
    minResourceFee: resourceFee.toString(),
    transactionData: data,
    result: { auth: [], retval: undefined },
  } as unknown as rpc.Api.SimulateTransactionSuccessResponse;
  return { raw, sim };
}

describe('fee bump fallback (rent spike)', () => {
  test('normal fees build a plain signed tx', () => {
    const { raw, sim } = setup(50_000n);
    const { tx, feeBumped, feeStroops } = signAssembled(raw, sim, kp, Networks.TESTNET);
    expect(feeBumped).toBe(false);
    expect(tx).toBeInstanceOf(Transaction);
    expect(feeStroops).toBe(50_100n);
  });

  test('the uint32 boundary: exactly at the limit stays plain, one stroop over bumps', () => {
    expect(feeFor(setup(UINT32_MAX - 100n).sim).needsBump).toBe(false);
    expect(feeFor(setup(UINT32_MAX - 99n).sim).needsBump).toBe(true);
  });

  test('5,000 XLM of rent goes out as a fee bump like stellar-cli builds it', () => {
    const resourceFee = 50_000_000_000n;
    const { raw, sim } = setup(resourceFee);
    const { tx, feeBumped, feeStroops } = signAssembled(raw, sim, kp, Networks.TESTNET);
    expect(feeBumped).toBe(true);
    expect(feeStroops).toBe(resourceFee + 200n);

    // Round trip through XDR, as the network receives it.
    const parsed = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET) as FeeBumpTransaction;
    expect(parsed).toBeInstanceOf(FeeBumpTransaction);
    expect(parsed.fee).toBe((resourceFee + 200n).toString());
    expect(parsed.feeSource).toBe(kp.publicKey());
    const inner = parsed.innerTransaction;
    expect(inner.fee).toBe('0');
    const ext = (inner.toEnvelope().toXdrObject() as unknown as {
      v1: { tx: { ext: { sorobanData: { resourceFee: bigint; resources: { instructions: number } } } } };
    }).v1.tx.ext.sorobanData;
    expect(BigInt(ext.resourceFee)).toBe(resourceFee);
    expect(ext.resources.instructions).toBe(1_000_000);
    expect(inner.sequence).toBe('42');
    expect(kp.verify(inner.hash(), inner.signatures[0]!.signature)).toBe(true);
    expect(kp.verify(parsed.hash(), parsed.signatures[0]!.signature)).toBe(true);
  });
});

describe('keepalive schedule', () => {
  const H = 3_600_000;
  const now = Date.parse('2026-12-23T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms);

  test('first run and every 6 h', () => {
    expect(shouldBump(null, now, 21_600, null)).toEqual({ bump: true, reason: 'schedule' });
    expect(shouldBump(ago(6 * H), now, 21_600, 100_000).bump).toBe(true);
    expect(shouldBump(ago(5 * H), now, 21_600, 100_000)).toEqual({ bump: false, reason: 'not_due' });
  });

  test('early when an entry is inside the 1 day threshold, at most hourly', () => {
    expect(shouldBump(ago(2 * H), now, 21_600, DAY_LEDGERS - 1)).toEqual({ bump: true, reason: 'ttl_low' });
    expect(shouldBump(ago(30 * 60_000), now, 21_600, DAY_LEDGERS - 1).bump).toBe(false);
    expect(shouldBump(ago(2 * H), now, 21_600, DAY_LEDGERS).bump).toBe(false);
  });
});

describe('tag entry key', () => {
  test('is the persistent ExecutableTag entry the SDK resolves ExternalRefs through', () => {
    const k = tagKey(TRIPWIRE, 'decoy-pool');
    expect(k.type).toBe('contractData');
    const d = (k as unknown as { contractData: { key: { type: string }; durability: { name: string } } })
      .contractData;
    expect(d.key.type).toBe('scvExecutableTag');
    expect(d.durability.name).toBe('persistent');
  });
});
