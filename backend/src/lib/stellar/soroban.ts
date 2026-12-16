import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  contract,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import type { Logger } from '../logger.ts';
import { ContractCallError, TRIP_ERRORS, contractCallError } from './errors.ts';
import { withRetry } from './rpc.ts';

// Reads simulate from the SDK's null account, so they need no funded key.
const { NULL_ACCOUNT } = contract;
/** Writes must land within this many seconds (tx time bound). */
const TX_TIMEOUT_SEC = 30;
// Polls 1 s apart past the time bound, so NOT_FOUND means the tx can no longer land.
const POLL_ATTEMPTS = TX_TIMEOUT_SEC + 15;

export type Executable =
  | { type: 'externalRef'; owner: string; tag: string }
  | { type: 'wasm'; hash: string }
  | { type: 'stellarAsset' };

export interface InstanceInfo {
  executable: Executable;
  liveUntilLedgerSeq: number | null;
}

export interface Submitted {
  hash: string;
  ledger: number;
  /** Max fee the tx could charge, in stroops. */
  feeStroops: string;
  feeBumped: boolean;
}

/** A keypair plus the hook that keeps it able to pay; KeeperKey implements it. */
export interface TxSigner {
  keypair: Keypair;
  ensureFunds(feeStroops: bigint): Promise<void>;
}

/** Account operations the keeper's funding logic needs. */
export interface FundingChain {
  accountExists(account: string): Promise<boolean>;
  nativeBalance(account: string): Promise<bigint | null>;
  friendbot(account: string): Promise<void>;
  mergeInto(donor: Keypair, destination: string): Promise<void>;
}

export const UINT32_MAX = 4_294_967_295n;

export interface SignedTx {
  tx: Transaction | FeeBumpTransaction;
  feeStroops: bigint;
  feeBumped: boolean;
}

/** Max fee a simulated invocation will charge: resource fee plus inclusion fee(s). */
export function feeFor(sim: rpc.Api.SimulateTransactionSuccessResponse): {
  resourceFee: bigint;
  total: bigint;
  needsBump: boolean;
} {
  const resourceFee = BigInt(sim.minResourceFee);
  const inclusion = BigInt(BASE_FEE);
  const needsBump = resourceFee + inclusion > UINT32_MAX;
  // A fee bump pays inclusion for two operations: the call and the bump itself.
  return { resourceFee, total: resourceFee + inclusion * (needsBump ? 2n : 1n), needsBump };
}

/**
 * Assembles and signs a simulated invocation. When rent pushes the fee past the
 * uint32 tx fee field, it does what stellar-cli does: the inner tx carries fee 0
 * and the real resourceFee, and a fee bump from the same account pays for it.
 */
export function signAssembled(
  raw: Transaction,
  sim: rpc.Api.SimulateTransactionSuccessResponse,
  signer: Keypair,
  passphrase: string,
): SignedTx {
  const { resourceFee, total, needsBump } = feeFor(sim);
  if (!needsBump) {
    const tx = rpc.assembleTransaction(raw, sim).build();
    tx.sign(signer);
    return { tx, feeStroops: total, feeBumped: false };
  }
  // The builder refuses fees above uint32, so assemble with a zero resource fee and patch the XDR.
  const zeroed = {
    ...sim,
    minResourceFee: '0',
    transactionData: new SorobanDataBuilder(sim.transactionData.build()).setResourceFee(0),
  };
  const draft = rpc.assembleTransaction(raw, zeroed).build();
  const wire = draft.toEnvelope().toXdrObject() as unknown as {
    v1: { tx: { fee: number; ext: { sorobanData: { resourceFee: bigint } } } };
  };
  wire.v1.tx.fee = 0;
  wire.v1.tx.ext.sorobanData.resourceFee = resourceFee;
  const inner = new Transaction(
    xdr.TransactionEnvelope.fromXdrObject(wire as unknown as Parameters<typeof xdr.TransactionEnvelope.fromXdrObject>[0]),
    passphrase,
  );
  inner.sign(signer);
  const tx = TransactionBuilder.buildFeeBumpTransaction(signer, BASE_FEE, inner, passphrase);
  tx.sign(signer);
  return { tx, feeStroops: total, feeBumped: true };
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

