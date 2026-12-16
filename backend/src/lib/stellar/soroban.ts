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

