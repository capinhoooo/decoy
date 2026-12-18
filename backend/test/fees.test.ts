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

