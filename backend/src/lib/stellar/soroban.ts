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
    xdr.TransactionEnvelope.fromXdrObject(
      wire as unknown as Parameters<typeof xdr.TransactionEnvelope.fromXdrObject>[0],
    ),
    passphrase,
  );
  inner.sign(signer);
  const tx = TransactionBuilder.buildFeeBumpTransaction(signer, BASE_FEE, inner, passphrase);
  tx.sign(signer);
  return { tx, feeStroops: total, feeBumped: true };
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** Low-level Soroban access: simulation, signed submission, ledger entry reads. */
export class Soroban implements FundingChain {
  private readonly specs = new Map<string, contract.Spec>();
  // One keeper account: serialize writes so concurrent jobs never reuse a sequence number.
  private writeChain: Promise<unknown> = Promise.resolve();

  constructor(
    readonly server: rpc.Server,
    readonly passphrase: string,
    private readonly log: Logger,
    /** Base wait before resending after TRY_AGAIN_LATER. */
    private readonly sendRetryMs = 2_000,
  ) {}

  private build(source: Account, contractId: string, method: string, args: xdr.ScVal[]) {
    return new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: this.passphrase })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(TX_TIMEOUT_SEC)
      .build();
  }

  /**
   * Read-only call. Throws ContractCallError when the contract rejects it;
   * `errorNames` is the callee's error enum, since codes overlap across contracts.
   */
  async simulate(
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
    errorNames: Record<number, string> = TRIP_ERRORS,
  ): Promise<xdr.ScVal> {
    return (await this.simulateAt(contractId, method, args, errorNames)).retval;
  }

  /** `simulate` plus the ledger the read reflects. */
  async simulateAt(
    contractId: string,
    method: string,
    args: xdr.ScVal[] = [],
    errorNames: Record<number, string> = TRIP_ERRORS,
  ): Promise<{ retval: xdr.ScVal; latestLedger: number }> {
    const tx = this.build(new Account(NULL_ACCOUNT, '0'), contractId, method, args);
    const sim = await withRetry(() => this.server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw contractCallError(method, sim.error, sim, errorNames);
    if (!sim.result) throw new ContractCallError(method, null, null, [], 'no result');
    return { retval: sim.result.retval, latestLedger: sim.latestLedger };
  }

  /** Simulates, signs, sends and waits for a write. Calls are serialized per process. */
  submit(
    signer: TxSigner,
    contractId: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<Submitted> {
    const run = this.writeChain.then(() => this.submitNow(signer, contractId, method, args));
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private async submitNow(
    signer: TxSigner,
    contractId: string,
    method: string,
    args: xdr.ScVal[],
  ): Promise<Submitted> {
    const kp = signer.keypair;
    const pk = kp.publicKey();
    // build() bumps an Account's sequence in place, so each build gets a fresh copy.
    const seq = (await withRetry(() => this.server.getAccount(pk))).sequenceNumber();
    const draft = this.build(new Account(pk, seq), contractId, method, args);
    const sim = await withRetry(() => this.server.simulateTransaction(draft));
    if (rpc.Api.isSimulationError(sim)) throw contractCallError(method, sim.error, sim);
    if (rpc.Api.isSimulationRestore(sim)) {
      throw new ContractCallError(method, null, null, [], 'archived entries need a restore first');
    }
    // Rent can be very high on testnet; top up before sending rather than fail on balance.
    await signer.ensureFunds(feeFor(sim).total);
    // Time bounds start after any top-up, so the whole window is left for sending.
    const raw = this.build(new Account(pk, seq), contractId, method, args);
    const { tx, feeStroops, feeBumped } = signAssembled(raw, sim, kp, this.passphrase);
    if (feeBumped) {
      this.log.warn(
        { method, feeStroops: feeStroops.toString() },
        'fee exceeds uint32, sending as a fee bump',
      );
    }

    return this.sendAndWait(tx, method, contractId, feeStroops, feeBumped);
  }

  /**
   * Extends ledger entries this process does not own to `extendTo` ledgers
   * (ExtendFootprintTTL is permissionless; the signer pays the rent). Serialized
   * with the other writes, fee-bumped like them when rent is high.
   */
  extendTtl(signer: TxSigner, keys: xdr.LedgerKey[], extendTo: number): Promise<Submitted> {
    const run = this.writeChain.then(() => this.extendNow(signer, keys, extendTo));
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private async extendNow(
    signer: TxSigner,
    keys: xdr.LedgerKey[],
    extendTo: number,
  ): Promise<Submitted> {
    const kp = signer.keypair;
    const pk = kp.publicKey();
    const seq = (await withRetry(() => this.server.getAccount(pk))).sequenceNumber();
    const build = () =>
      new TransactionBuilder(new Account(pk, seq), {
        fee: BASE_FEE,
        networkPassphrase: this.passphrase,
      })
        .addOperation(Operation.extendFootprintTtl({ extendTo }))
        .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
        .setTimeout(TX_TIMEOUT_SEC)
        .build();
    const sim = await withRetry(() => this.server.simulateTransaction(build()));
    if (rpc.Api.isSimulationError(sim)) throw contractCallError('extend_ttl', sim.error, sim);
    await signer.ensureFunds(feeFor(sim).total);
    const { tx, feeStroops, feeBumped } = signAssembled(build(), sim, kp, this.passphrase);
    return this.sendAndWait(tx, 'extend_ttl', null, feeStroops, feeBumped);
  }

  private async sendAndWait(
    tx: Transaction | FeeBumpTransaction,
    method: string,
    contractId: string | null,
    feeStroops: bigint,
    feeBumped: boolean,
  ): Promise<Submitted> {
    let sent = await withRetry(() => this.server.sendTransaction(tx));
    for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 3; i++) {
      await new Promise((r) => setTimeout(r, this.sendRetryMs * (i + 1)));
      sent = await withRetry(() => this.server.sendTransaction(tx));
    }
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      const code = (sent.errorResult as { result?: { type?: string } } | undefined)?.result?.type;
      throw contractCallError(method, `send ${sent.status}: ${code ?? 'rejected'}`, sent);
    }

    const res = await this.server.pollTransaction(sent.hash, {
      attempts: POLL_ATTEMPTS,
      sleepStrategy: rpc.BasicSleepStrategy,
    });
    if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
      throw new Error(
        `${method}: tx ${sent.hash} not found after ${POLL_ATTEMPTS} s; its ${TX_TIMEOUT_SEC} s time bound has passed`,
      );
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw contractCallError(method, `tx ${sent.hash} failed`, res);
    }
    const out = {
      hash: sent.hash,
      ledger: res.ledger,
      feeStroops: feeStroops.toString(),
      feeBumped,
    };
    this.log.info({ method, contractId, ...out }, 'tx confirmed');
    return out;
  }

  /** Contract spec read from the deployed wasm; cached because a wasm never changes. */
  /**
   * Only settled specs are cached: on Workers a pending load belongs to the request that
   * started it, and one cached across requests never settles for the next (a stuck isolate).
   */
  async spec(contractId: string): Promise<contract.Spec> {
    const cached = this.specs.get(contractId);
    if (cached) return cached;
    const wasm = await withRetry(() => this.server.getContractWasmByContractId(contractId));
    const spec = contract.Spec.fromWasm(wasm);
    this.specs.set(contractId, spec);
    return spec;
  }

  /**
   * Instance entries for many contracts in one getLedgerEntries call. This is the
   * only off-chain proof that a pool follows the tag: `executable` must be
   * ExternalRef(tripwire, tag), which no explorer shows today.
   */
  async instances(contractIds: string[]): Promise<Map<string, InstanceInfo>> {
    const out = new Map<string, InstanceInfo>();
    if (contractIds.length === 0) return out;
    const keys = contractIds.map((id) => new Contract(id).getFootprint());
    const res = await withRetry(() => this.server.getLedgerEntries(...keys));
    for (const e of res.entries) {
      if (e.val.type !== 'contractData') continue;
      const data = e.val.contractData;
      if (data.val.type !== 'scvContractInstance') continue;
      const id = Address.fromScAddress(data.contract).toString();
      out.set(id, {
        executable: describeExecutable(data.val.instance.executable),
        liveUntilLedgerSeq: e.liveUntilLedgerSeq ?? null,
      });
    }
    return out;
  }

  /** Hash a tag resolves to, read from the owner's tag entry without invoking it. */
  async resolveRef(owner: string, tag: string): Promise<string> {
    const ref = new xdr.ContractExecutableExternalRef({
      executableOwner: new Address(owner).toScAddress(),
      tag,
    });
    return hex(await withRetry(() => this.server.getExternalRefWasmHash(ref)));
  }

  /** Wasm bytes of an uploaded code entry, or null if absent or archived. */
  async code(hashHex: string): Promise<Uint8Array | null> {
    const key = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.from(hashHex, 'hex') }),
    );
    const res = await withRetry(() => this.server.getLedgerEntries(key));
    const e = res.entries[0];
    return e && e.val.type === 'contractCode' ? e.val.contractCode.code : null;
  }

  /** Raw ledger entry read, used for TTL reports. */
  entries(keys: xdr.LedgerKey[]): Promise<rpc.Api.GetLedgerEntriesResponse> {
    return withRetry(() => this.server.getLedgerEntries(...keys));
  }

  async accountExists(account: string): Promise<boolean> {
    return (await this.nativeBalance(account)) !== null;
  }

  /** Native balance in stroops, or null when the account does not exist. */
  async nativeBalance(account: string): Promise<bigint | null> {
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrPublicKey() }),
    );
    const res = await this.entries([key]);
    const e = res.entries[0];
    return e && e.val.type === 'account' ? BigInt(e.val.account.balance) : null;
  }

  async friendbot(account: string): Promise<void> {
    await withRetry(() => this.server.fundAddress(account), { retries: 2, baseMs: 1_000 });
  }

  /** Merges `donor` (a fresh friendbot account) into `destination`, moving its whole balance. */
  async mergeInto(donor: Keypair, destination: string): Promise<void> {
    const account = await withRetry(() => this.server.getAccount(donor.publicKey()));
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(Operation.accountMerge({ destination }))
      .setTimeout(TX_TIMEOUT_SEC)
      .build();
    tx.sign(donor);
    const sent = await withRetry(() => this.server.sendTransaction(tx));
    if (sent.status === 'ERROR') throw new Error(`accountMerge into ${destination} rejected`);
    const res = await this.server.pollTransaction(sent.hash, {
      attempts: POLL_ATTEMPTS,
      sleepStrategy: rpc.BasicSleepStrategy,
    });
    if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`accountMerge ${sent.hash} ended ${res.status}`);
    }
  }

  latestLedger(): Promise<number> {
    return withRetry(() => this.server.getLatestLedger()).then((l) => l.sequence);
  }
}

export function describeExecutable(exe: xdr.ContractExecutable): Executable {
  switch (exe.type) {
    case 'contractExecutableExternalRef':
      return {
        type: 'externalRef',
        owner: Address.fromScAddress(exe.externalRef.executableOwner).toString(),
        tag: exe.externalRef.tag.toString(),
      };
    case 'contractExecutableWasm':
      return { type: 'wasm', hash: hex(exe.wasmHash.value) };
    default:
      return { type: 'stellarAsset' };
  }
}
