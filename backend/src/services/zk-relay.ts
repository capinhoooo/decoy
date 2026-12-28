import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  hash as sha256,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { ZkConfig, ZkRelayConfig } from '../config.ts';
import { PublicError, upstreamFailed } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import type { PrismaClient } from '../lib/prisma.ts';
import { faucetAuthViolations, relayerAuthViolations } from '../lib/stellar/auth-guard.ts';
import { CLAIMER_ERRORS, ContractCallError, POOL_ERRORS, TRIP_ERRORS, contractCallError } from '../lib/stellar/errors.ts';
import { withRetry } from '../lib/stellar/rpc.ts';
import { Soroban, feeFor, signAssembled } from '../lib/stellar/soroban.ts';
import { decodeSnap } from '../lib/stellar/tripwire.ts';

export const RELAY_ENDPOINTS = ['announce', 'upload', 'deploy', 'fund', 'claim'] as const;
export type RelayEndpoint = (typeof RELAY_ENDPOINTS)[number];

/** UltraHonk ZK proof of zk/anon_claim: fixed by the verification key compiled into the claimer. */
export const PROOF_BYTES = 7616;
/** root, nullifier_hash, recipient, tripwire, wasm_hi, wasm_lo; 32 bytes each, as `claim_anon` reads them. */
export const PUBLIC_INPUTS_BYTES = 6 * 32;
export const MAX_WASM_BYTES = 64 * 1024;
/** The demo decoy is seeded with 1,000 ZKA and 2,000 ZKB; the faucet never sends more than this per token. */
export const FUND_MAX_STROOPS = 10_000n * 10_000_000n;
/** RPC calls one relay request may make: Workers free allows 50 subrequests, one goes to Postgres. */
export const RPC_BUDGET = 45;
/** Waiting for a tx stops here and the API answers PENDING; the client polls GET /v1/zk/tx/:hash. */
export const REQUEST_DEADLINE_MS = 20_000;

const TX_TIMEOUT_SEC = 30;
// Past the 30 s time bound a NOT_FOUND tx can no longer land.
const STALE_MS = 60_000;
const BN254_R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const RETRY = { retries: 1, baseMs: 250 };
const ALL_ERRORS = { ...TRIP_ERRORS, ...CLAIMER_ERRORS };

export type TxStatus = 'SUCCESS' | 'PENDING' | 'ALREADY_DONE';

export interface RelayTx {
  status: TxStatus;
  /** null when nothing was sent because the step was already done. */
  txHash: string | null;
  ledger: number | null;
}
export interface AnnounceResult extends RelayTx {
  exploit: string;
}
export interface UploadResult extends RelayTx {
  wasmHash: string;
}
export interface DeployResult extends RelayTx {
  exploit: string;
}
export interface FundTransfer extends Omit<RelayTx, 'status'> {
  status: TxStatus | 'NOT_SENT';
  token: string;
  /** Stroops, as a decimal string. */
  amount: string;
}
export interface FundResult {
  status: TxStatus;
  exploit: string;
  /** Every transfer hash known for this exploit, sent now or earlier. */
  txHashes: string[];
  transfers: FundTransfer[];
}
export interface ClaimInput {
  proof: Uint8Array;
  publicInputs: Uint8Array;
  recipient: string;
  wasmHash: string;
}
export interface ClaimResult extends RelayTx {
  envelopeBytes: number;
}
export interface TxView {
  txHash: string;
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  ledger: number | null;
}

/** What the HTTP layer needs for relayed anonymous claims. Inputs are already shape-checked. */
export interface ZkRelayer {
  announce(wasmHash: string): Promise<AnnounceResult>;
  upload(wasm: Uint8Array): Promise<UploadResult>;
  deploy(wasmHash: string): Promise<DeployResult>;
  fund(exploit: string): Promise<FundResult>;
  claim(input: ClaimInput): Promise<ClaimResult>;
  tx(hash: string): Promise<TxView>;
}

/** Daily counters and funding markers, shared by every instance (Postgres `Cursor` rows). */
export interface RelayStore {
  /** Adds one to `key` and returns the new count, atomically. */
  count(key: string): Promise<number>;
  /** Creates `id` holding `value`; false when it exists. */
  claim(id: string, value: string): Promise<boolean>;
  read(id: string): Promise<{ value: string; at: Date } | null>;
  /** Sets `id` to `to` only while it still holds `from`. */
  swap(id: string, from: string, to: string): Promise<boolean>;
}

/** Rows live next to the workers' cursors under `zk-relay:` and `zk-fund:` keys, so no migration is needed. */
export class PrismaRelayStore implements RelayStore {
  constructor(private readonly prisma: PrismaClient) {}

  async count(key: string): Promise<number> {
    // One unique field in where and create: Prisma sends INSERT ... ON CONFLICT, atomic across instances.
    const row = await this.prisma.cursor.upsert({
      where: { id: key },
      create: { id: key, value: '', ledger: 1 },
      update: { ledger: { increment: 1 } },
    });
    return row.ledger;
  }

  async claim(id: string, value: string): Promise<boolean> {
    try {
      await this.prisma.cursor.create({ data: { id, value, ledger: 0 } });
      return true;
    } catch (err) {
      if ((err as { code?: unknown }).code === 'P2002') return false;
      throw err;
    }
  }

  async read(id: string): Promise<{ value: string; at: Date } | null> {
    const row = await this.prisma.cursor.findUnique({ where: { id } });
    return row ? { value: row.value, at: row.updatedAt } : null;
  }

  async swap(id: string, from: string, to: string): Promise<boolean> {
    const r = await this.prisma.cursor.updateMany({ where: { id, value: from }, data: { value: to } });
    return r.count === 1;
  }
}

export const relayNotEnabled = () =>
  new PublicError(404, 'NOT_ENABLED', 'The ZK relayer is not enabled on this API');

type Mapped = readonly [status: number, code: string, message: string];

const CLAIMER_PUBLIC: Record<number, Mapped> = {
  300: [422, 'ZK_INVALID_PUBLIC_INPUTS', 'publicInputs must be 6 field elements, 192 bytes'],
  301: [422, 'ZK_NON_CANONICAL', 'the root or nullifier hash is not a canonical BN254 field element'],
  302: [409, 'ZK_UNKNOWN_ROOT', "the proof's Merkle root is unknown to the claimer or has expired"],
  303: [409, 'ZK_NOT_ANNOUNCED', 'the Wasm hash is not announced, or its announcement expired'],
  304: [409, 'ZK_ROOT_TOO_NEW', 'the proof uses a root recorded at or after the announcement; prove against an earlier root'],
  305: [422, 'ZK_RECIPIENT_MISMATCH', 'the proof was made for another recipient'],
  306: [422, 'ZK_SCOPE_MISMATCH', 'the proof was made for another tripwire'],
  307: [422, 'ZK_EXPLOIT_MISMATCH', 'the proof was made for another Wasm hash'],
  308: [409, 'ZK_NULLIFIER_USED', 'this note has already claimed'],
  309: [422, 'ZK_PROOF_REJECTED', 'the verifier rejected the proof'],
  310: [409, 'ZK_TREE_FULL', 'the claimer tree is full'],
  311: [422, 'ZK_INVALID_LEAF', 'the leaf is not a canonical field element'],
  312: [502, 'ZK_INVALID_VK', 'the claimer verification key is invalid'],
  313: [409, 'ZK_NO_USABLE_ROOT', 'no usable Merkle root: commit a note at least one ledger before announcing'],
};

// Pool codes 2 to 5 overlap tripwire codes and can surface from the exploit, so only unambiguous ones are named.
const TRIPWIRE_PUBLIC: Record<number, Mapped> = {
  1: [409, 'FLEET_NOT_ARMED', 'the fleet is frozen: there is nothing left to claim'],
  7: [422, 'NO_BREACH', 'the exploit did not drain the decoy; is it funded?'],
  9: [422, 'UNPUBLISHED_WASM', 'the tripwire does not accept this exploit Wasm'],
  10: [503, 'BOUNTY_UNFUNDED', 'the tripwire cannot pay the bounty right now'],
  13: [409, 'NO_COMMIT', 'the tripwire holds no commitment for this Wasm hash'],
  14: [409, 'COMMIT_TOO_FRESH', 'the tripwire commitment is too fresh; retry in a few ledgers'],
  18: [409, 'NOT_FIRST_COMMIT', 'another hunter committed to this Wasm hash first'],
  19: [422, 'NOT_WASM_EXPLOIT', 'the exploit is not a Wasm contract'],
};

const mapped = ([status, code, message]: Mapped, suffix = '') => new PublicError(status, code, message + suffix);

/** A refused simulation or transaction as a public error; claimer codes first, they never overlap. */
export function publicContractError(err: ContractCallError, what: string): PublicError {
  const code = err.contractCode;
  const tag = code !== null ? ` (#${code})` : '';
  if (code !== null && CLAIMER_PUBLIC[code]) return mapped(CLAIMER_PUBLIC[code], tag);
  if (code !== null && TRIPWIRE_PUBLIC[code]) return mapped(TRIPWIRE_PUBLIC[code], tag);
  if (code !== null) return new PublicError(422, 'CONTRACT_REJECTED', `${what} was refused by contract error #${code}`);
  return new PublicError(422, 'SIMULATION_FAILED', `${what} failed in simulation`);
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const bytes32 = (h: string) => xdr.ScVal.scvBytes(Buffer.from(h, 'hex'));
const addr = (a: string) => new Address(a).toScVal();

/** The circuit's encoding of an address: sha256 of its ScVal XDR with the top byte cleared. */
export function addressField(address: string): string {
  const h = Buffer.from(sha256(new Address(address).toScVal().toXDR()));
  h[0] = 0;
  return h.toString('hex');
}

/** A Wasm hash as two 128-bit limbs (high, low), each left-padded to 32 bytes. */
export function wasmLimbs(wasmHash: string): [string, string] {
  return ['00'.repeat(16) + wasmHash.slice(0, 32), '00'.repeat(16) + wasmHash.slice(32)];
}

/** Fields of the public inputs as 64-char hex, in claim_anon's order. */
export function publicFields(pi: Uint8Array): string[] {
  return Array.from({ length: 6 }, (_, i) => hex(pi.subarray(i * 32, (i + 1) * 32)));
}

/** Uploadable Wasm: size bounds and the module header (magic and version 1). */
export function wasmProblem(wasm: Uint8Array): string | null {
  if (wasm.length < 8) return 'wasm is too short to be a module';
  if (wasm.length > MAX_WASM_BYTES) return `wasm must be at most ${MAX_WASM_BYTES} bytes`;
  const head = hex(wasm.subarray(0, 8));
  return head === '0061736d01000000' ? null : 'wasm must start with the WebAssembly magic and version 1';
}

interface Ctx {
  rpc: rpc.Server;
  soroban: Soroban;
  deadline: number;
  left(): number;
}

interface Sent {
  hash: string;
  status: 'SUCCESS' | 'PENDING';
  ledger: number | null;
  envelopeBytes: number;
  retval: xdr.ScVal | null;
  seq: bigint;
}

interface Tracker {
  /** Signed, about to reach the network. */
  signed(hash: string): Promise<void>;
  /** Final on chain, or refused before it could land. */
  settled(hash: string | null, ok: boolean): Promise<void>;
}

/** RPC calls counted against the request's subrequest budget; refused once it is spent. */
export function budgeted(server: rpc.Server, max: number): { server: rpc.Server; left: () => number } {
  let used = 0;
  const proxy = new Proxy(server, {
    get(target, key) {
      const v = Reflect.get(target, key, target) as unknown;
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        if (used >= max) throw new PublicError(503, 'RPC_BUDGET', 'This request used up its RPC calls, retry it');
        used++;
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { server: proxy, left: () => max - used };
}

export interface ZkRelayDeps {
  server: rpc.Server;
  passphrase: string;
  store: RelayStore;
  log: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollIntervalMs?: number;
  deadlineMs?: number;
  budget?: number;
}

/**
 * Sends the anonymous-claim steps from the relayer key so the hunter's account touches
 * nothing but its commit. Only the configured claimer is ever called; each call is
 * simulated and refused on error, refused if the simulation asks for any signature,
 * capped in fee and in transactions per day. Never logs a proof, a note or a key.
 */
export class ZkRelayService implements ZkRelayer {
  private readonly relayer: Keypair | null;
  private readonly faucet: Keypair | null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  // A settled boolean, never a promise: safe to keep across Worker requests.
  private scopeOk = false;

  constructor(
    private readonly zk: ZkConfig | null,
    private readonly deps: ZkRelayDeps,
  ) {
    const relay = zk?.relay ?? null;
    this.relayer = relay ? Keypair.fromSecret(relay.relayerSecret) : null;
    this.faucet = relay?.faucetSecret ? Keypair.fromSecret(relay.faucetSecret) : null;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Public keys only, for the startup log. */
  get accounts(): { relayer: string | null; faucet: string | null } {
    return { relayer: this.relayer?.publicKey() ?? null, faucet: this.faucet?.publicKey() ?? null };
  }

  private on(): { zk: ZkConfig; relay: ZkRelayConfig; relayer: Keypair } {
    const zk = this.zk;
    if (!zk?.relay || !this.relayer) throw relayNotEnabled();
    return { zk, relay: zk.relay, relayer: this.relayer };
  }

  private ctx(): Ctx {
    const b = budgeted(this.deps.server, this.deps.budget ?? RPC_BUDGET);
    return {
      rpc: b.server,
      soroban: new Soroban(b.server, this.deps.passphrase, this.deps.log),
      deadline: this.now() + (this.deps.deadlineMs ?? REQUEST_DEADLINE_MS),
      left: b.left,
    };
  }

  /** Turns anything unexpected into a public 502 and logs it without request data. */
  private async guard<T>(endpoint: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PublicError) throw err;
      if (err instanceof ContractCallError) {
        this.deps.log.warn({ endpoint, method: err.method, code: err.contractCode }, 'zk relay: chain read refused');
        throw publicContractError(err, err.method);
      }
      this.deps.log.error({ endpoint, err: err instanceof Error ? err.message : String(err) }, 'zk relay failed');
      throw upstreamFailed();
    }
  }

  private read(ctx: Ctx, contractId: string, method: string, args: xdr.ScVal[] = [], names = ALL_ERRORS) {
    return ctx.soroban.simulate(contractId, method, args, names);
  }

  /** The claimer must hunt on ZK_TRIPWIRE_ID, or the relayer would serve another fleet. */
  private async scope(ctx: Ctx, zk: ZkConfig): Promise<void> {
    if (this.scopeOk) return;
    const tw = String(scValToNative(await this.read(ctx, zk.claimerId, 'tripwire')));
    if (tw !== zk.tripwireId) {
      this.deps.log.error({ claimer: zk.claimerId, claimerTripwire: tw, configured: zk.tripwireId }, 'zk relay: claimer scope mismatch');
      throw new PublicError(502, 'ZK_MISCONFIGURED', 'ZK claimer does not belong to the configured tripwire');
    }
    this.scopeOk = true;
  }

  private async announcedAt(ctx: Ctx, zk: ZkConfig, wasmHash: string): Promise<number | null> {
    const v = await this.read(ctx, zk.claimerId, 'announced_at', [bytes32(wasmHash)]);
    return v.type === 'scvVoid' ? null : Number(scValToNative(v));
  }

  private async exploitOf(ctx: Ctx, zk: ZkConfig, wasmHash: string): Promise<string> {
    return new Address(String(scValToNative(await this.read(ctx, zk.claimerId, 'exploit_of', [bytes32(wasmHash)])))).toString();
  }

  /** Counts one transaction against today's cap for `endpoint`, before it is sent. */
  private async reserve(endpoint: RelayEndpoint, cap: number): Promise<void> {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const n = await this.deps.store.count(`zk-relay:${endpoint}:${day}`);
    if (n > cap) {
      this.deps.log.warn({ endpoint, cap, alert: 'ZK_RELAY_DAILY_CAP' }, 'zk relay: daily cap reached');
      throw new PublicError(429, 'DAILY_CAP_REACHED', `The relayer sent its ${cap} ${endpoint} transactions for today; retry after 00:00 UTC`);
    }
  }

  /**
   * Simulates `op` from `signer`, refuses it on error, on any unexpected auth entry or above the
   * fee cap, then signs, sends and waits until the request deadline. A tx still in flight then is
   * returned as PENDING.
   */
  private async send(
    ctx: Ctx,
    p: {
      signer: Keypair;
      op: xdr.Operation;
      label: string;
      endpoint: RelayEndpoint;
      violations: (auth: readonly xdr.SorobanAuthorizationEntry[]) => string[];
      relay: ZkRelayConfig;
      seq?: bigint;
      track?: Tracker;
    },
  ): Promise<Sent> {
    const { log } = this.deps;
    const pk = p.signer.publicKey();
    let seq = p.seq;
    if (seq === undefined) {
      const acct = await withRetry(() => ctx.rpc.getAccount(pk), RETRY).catch((err: unknown) => {
        if (err instanceof PublicError) throw err;
        log.error({ account: pk, alert: 'ZK_RELAYER_UNFUNDED', err: (err as Error).message }, 'zk relay: account unreadable');
        throw new PublicError(503, 'RELAYER_UNAVAILABLE', 'The relayer account is not available, try again later');
      });
      seq = BigInt(acct.sequenceNumber());
    }
    const s = seq;
    const build = () =>
      new TransactionBuilder(new Account(pk, s.toString()), { fee: BASE_FEE, networkPassphrase: this.deps.passphrase })
        .addOperation(p.op)
        .setTimeout(TX_TIMEOUT_SEC)
        .build();

    const sim = await withRetry(() => ctx.rpc.simulateTransaction(build()), RETRY);
    if (rpc.Api.isSimulationError(sim)) {
      const err = contractCallError(p.label, sim.error, sim, ALL_ERRORS);
      // The method and code only: diagnostics can carry the proof and the recipient.
      log.info({ endpoint: p.endpoint, method: p.label, code: err.contractCode }, 'zk relay: simulation refused');
      throw publicContractError(err, p.label);
    }
    if (rpc.Api.isSimulationRestore(sim)) {
      throw new PublicError(409, 'RESTORE_NEEDED', `${p.label} touches archived entries that must be restored first`);
    }
    const violations = p.violations(sim.result?.auth ?? []);
    if (violations.length) {
      log.warn({ endpoint: p.endpoint, method: p.label, violations, alert: 'ZK_RELAY_AUTH_REFUSED' }, 'zk relay: refusing to sign');
      throw new PublicError(422, 'RELAY_REFUSED', `${p.label} asks for a signature the relayer never gives`);
    }
    const fee = feeFor(sim).total;
    if (fee > p.relay.maxFeeStroops) {
      log.warn({ endpoint: p.endpoint, method: p.label, feeStroops: fee.toString() }, 'zk relay: fee above cap');
      throw new PublicError(422, 'FEE_TOO_HIGH', `${p.label} would cost up to ${xlm(fee)} XLM, above the relayer's ${xlm(p.relay.maxFeeStroops)} XLM cap`);
    }
    await this.reserve(p.endpoint, p.relay.dailyCap);

    const { tx } = signAssembled(build(), sim, p.signer, this.deps.passphrase);
    const hash = hex(tx.hash());
    const envelopeBytes = tx.toEnvelope().toXDR().length;
    await p.track?.signed(hash);
    let sent = await withRetry(() => ctx.rpc.sendTransaction(tx), RETRY);
    for (let i = 0; sent.status === 'TRY_AGAIN_LATER' && i < 2; i++) {
      await this.sleep(1_000);
      sent = await withRetry(() => ctx.rpc.sendTransaction(tx), RETRY);
    }
    if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') {
      await p.track?.settled(hash, false);
      throw this.sendRefused(p, sent);
    }
    log.info({ endpoint: p.endpoint, method: p.label, txHash: hash, feeStroops: fee.toString() }, 'zk relay: tx sent');

    const res = await this.poll(ctx, hash);
    if (res?.status === rpc.Api.GetTransactionStatus.FAILED) {
      await p.track?.settled(hash, false);
      const err = contractCallError(p.label, `tx ${hash} failed`, res, ALL_ERRORS);
      log.warn({ endpoint: p.endpoint, method: p.label, txHash: hash, code: err.contractCode }, 'zk relay: tx failed');
      const pub = publicContractError(err, p.label);
      throw new PublicError(pub.statusCode, pub.code, `${pub.message}; tx ${hash} failed on chain`);
    }
    if (res?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      await p.track?.settled(hash, true);
      return { hash, status: 'SUCCESS', ledger: res.ledger, envelopeBytes, retval: sim.result?.retval ?? null, seq: s };
    }
    return { hash, status: 'PENDING', ledger: null, envelopeBytes, retval: sim.result?.retval ?? null, seq: s };
  }

  private sendRefused(p: { label: string; endpoint: string; signer: Keypair }, sent: rpc.Api.SendTransactionResponse): PublicError {
    const r = sent.errorResult as unknown as
      | { result?: { type?: string; innerResultPair?: { result?: { result?: { type?: string } } } } }
      | undefined;
    const type = r?.result?.type === 'txFeeBumpInnerFailed' ? r.result.innerResultPair?.result?.result?.type : r?.result?.type;
    this.deps.log.warn({ endpoint: p.endpoint, method: p.label, status: sent.status, result: type ?? null }, 'zk relay: send refused');
    if (type === 'txBadSeq') return new PublicError(503, 'RELAYER_BUSY', 'The relayer is sending another transaction, retry in a few seconds');
    if (type === 'txInsufficientBalance' || type === 'txInsufficientFee') {
      this.deps.log.error({ account: p.signer.publicKey(), alert: 'ZK_RELAYER_UNFUNDED' }, 'zk relay: account cannot pay');
      return new PublicError(503, 'RELAYER_UNAVAILABLE', 'The relayer account is not available, try again later');
    }
    if (sent.status === 'TRY_AGAIN_LATER') return new PublicError(503, 'RPC_BUSY', 'Stellar RPC is busy, retry shortly');
    return new PublicError(502, 'SUBMIT_REJECTED', `${p.label} was rejected by the network`);
  }

  /** Polls until the deadline or the budget; null means still in flight. */
  private async poll(ctx: Ctx, hash: string): Promise<rpc.Api.GetTransactionResponse | null> {
    const interval = this.deps.pollIntervalMs ?? 1_500;
    while (this.now() + interval <= ctx.deadline && ctx.left() > 0) {
      await this.sleep(interval);
      const res = await ctx.rpc.getTransaction(hash).catch((err: unknown) => {
        if (err instanceof PublicError) throw err;
        return null;
      });
      if (res && res.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return res;
    }
    return null;
  }

  private relayed(zk: ZkConfig, relayer: Keypair) {
    return (auth: readonly xdr.SorobanAuthorizationEntry[]) => relayerAuthViolations(auth, zk.claimerId, relayer.publicKey());
  }

  private result(s: Sent): RelayTx {
    return { status: s.status, txHash: s.hash, ledger: s.ledger };
  }

  async announce(wasmHash: string): Promise<AnnounceResult> {
    const { zk, relay, relayer } = this.on();
    return this.guard('announce', async () => {
      const ctx = this.ctx();
      await this.scope(ctx, zk);
      if ((await this.announcedAt(ctx, zk, wasmHash)) !== null) {
        return { status: 'ALREADY_DONE', txHash: null, ledger: null, exploit: await this.exploitOf(ctx, zk, wasmHash) };
      }
      const s = await this.send(ctx, {
        signer: relayer,
        op: new Contract(zk.claimerId).call('announce', bytes32(wasmHash)),
        label: 'announce',
        endpoint: 'announce',
        violations: this.relayed(zk, relayer),
        relay,
      });
      const exploit = s.retval ? new Address(String(scValToNative(s.retval))).toString() : await this.exploitOf(ctx, zk, wasmHash);
      return { ...this.result(s), exploit };
    });
  }

  async upload(wasm: Uint8Array): Promise<UploadResult> {
    const { zk, relay, relayer } = this.on();
    const problem = wasmProblem(wasm);
    if (problem) throw new PublicError(400, 'BAD_REQUEST', problem);
    const wasmHash = hex(sha256(Buffer.from(wasm)));
    return this.guard('upload', async () => {
      const ctx = this.ctx();
      await this.scope(ctx, zk);
      // Uploading reveals the hash; before the announcement anyone could commit to it first.
      if ((await this.announcedAt(ctx, zk, wasmHash)) === null) {
        throw new PublicError(409, 'ZK_NOT_ANNOUNCED', 'announce this Wasm hash before uploading it');
      }
      const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }));
      if ((await ctx.soroban.entries([code])).entries.length > 0) {
        return { status: 'ALREADY_DONE', txHash: null, ledger: null, wasmHash };
      }
      const s = await this.send(ctx, {
        signer: relayer,
        op: Operation.uploadContractWasm({ wasm: Buffer.from(wasm) }),
        label: 'upload',
        endpoint: 'upload',
        violations: this.relayed(zk, relayer),
        relay,
      });
      return { ...this.result(s), wasmHash };
    });
  }

  async deploy(wasmHash: string): Promise<DeployResult> {
    const { zk, relay, relayer } = this.on();
    return this.guard('deploy', async () => {
      const ctx = this.ctx();
      await this.scope(ctx, zk);
      const [at, exploit] = await Promise.all([this.announcedAt(ctx, zk, wasmHash), this.exploitOf(ctx, zk, wasmHash)]);
      if (at === null) throw mapped(CLAIMER_PUBLIC[303]!);
      const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }));
      const { entries } = await ctx.soroban.entries([new Contract(exploit).getFootprint(), code]);
      if (entries.some((e) => e.val.type === 'contractData')) {
        return { status: 'ALREADY_DONE', txHash: null, ledger: null, exploit };
      }
      if (!entries.some((e) => e.val.type === 'contractCode')) {
        throw new PublicError(409, 'WASM_NOT_UPLOADED', 'upload the exploit Wasm before deploying it');
      }
      const s = await this.send(ctx, {
        signer: relayer,
        op: new Contract(zk.claimerId).call('deploy_exploit', bytes32(wasmHash)),
        label: 'deploy_exploit',
        endpoint: 'deploy',
        violations: this.relayed(zk, relayer),
        relay,
      });
      return { ...this.result(s), exploit };
    });
  }

  /**
   * Testnet faucet for the demo exploit's capital: the decoy's reserves in its two test tokens,
   * from the ZK fleet's admin, only to an exploit the claimer deployed for an announced hash,
   * once per exploit and token. Real hunters fund their own exploit from unlinked capital.
   */
  async fund(exploit: string): Promise<FundResult> {
    const { zk, relay } = this.on();
    const faucet = this.faucet;
    if (!faucet) throw new PublicError(404, 'NOT_ENABLED', 'The testnet faucet is not enabled on this API');
    return this.guard('fund', async () => {
      const ctx = this.ctx();
      await this.scope(ctx, zk);
      const inst = (await ctx.soroban.instances([exploit])).get(exploit);
      const notOurs = new PublicError(409, 'NOT_CLAIMER_EXPLOIT', 'only an exploit the claimer deployed for an announced Wasm hash can be funded');
      if (inst?.executable.type !== 'wasm') throw notOurs;
      const wasmHash = inst.executable.hash;
      const [at, of] = await Promise.all([this.announcedAt(ctx, zk, wasmHash), this.exploitOf(ctx, zk, wasmHash)]);
      if (at === null || of !== exploit) throw notOurs;

      const pools = scValToNative(await this.read(ctx, zk.tripwireId, 'fleet')) as unknown[];
      const decoy = pools[0] ? String(pools[0]) : null;
      if (!decoy) throw new PublicError(409, 'DECOY_EMPTY', 'the ZK fleet has no decoy pool');
      const [stateV, tokensV] = await Promise.all([
        this.read(ctx, decoy, 'state', [], POOL_ERRORS),
        this.read(ctx, decoy, 'tokens', [], POOL_ERRORS),
      ]);
      const [ra, rb] = decodeSnap(scValToNative(stateV));
      const tokens = (scValToNative(tokensV) as unknown[]).map(String);
      if (tokens.length !== 2) throw new Error('decoy tokens() is not a pair');
      const wants: [string, bigint][] = [
        [tokens[0]!, ra],
        [tokens[1]!, rb],
      ];
      for (const [, amount] of wants) {
        if (amount <= 0n) throw new PublicError(409, 'DECOY_EMPTY', 'the decoy holds no reserves: the fleet was already drained');
        if (amount > FUND_MAX_STROOPS) throw new PublicError(409, 'FUND_LIMIT', 'the decoy reserves exceed what the testnet faucet sends');
      }
      const balances = await Promise.all(
        wants.map(async ([token]) => BigInt(scValToNative(await this.read(ctx, token, 'balance', [addr(exploit)])) as bigint)),
      );

      const transfers: FundTransfer[] = [];
      let seq: bigint | undefined;
      let blocked = false;
      for (const [i, [token, amount]] of wants.entries()) {
        const base = { token, amount: amount.toString() };
        if ((balances[i] as bigint) >= amount) {
          transfers.push({ ...base, status: 'ALREADY_DONE', txHash: null, ledger: null });
          continue;
        }
        // One tx per account per ledger: the next transfer waits for this one, and needs about 4 calls.
        if (blocked || ctx.left() < 6 || this.now() >= ctx.deadline) {
          transfers.push({ ...base, status: 'NOT_SENT', txHash: null, ledger: null });
          blocked = true;
          continue;
        }
        const t = await this.fundOne(ctx, { zk, relay, faucet, token, exploit, amount, seq });
        transfers.push({ ...base, status: t.status, txHash: t.txHash, ledger: t.ledger });
        if (t.status === 'PENDING') blocked = true;
        seq = t.nextSeq;
      }
      const status: TxStatus = transfers.some((t) => t.status === 'PENDING' || t.status === 'NOT_SENT')
        ? 'PENDING'
        : transfers.every((t) => t.status === 'ALREADY_DONE')
          ? 'ALREADY_DONE'
          : 'SUCCESS';
      const txHashes = transfers.flatMap((t) => (t.txHash ? [t.txHash] : []));
      return { status, exploit, txHashes, transfers };
    });
  }

  /**
   * One transfer under a `zk-fund:` marker: `sending:<nonce>` while this request owns it,
   * `sent:<hash>` once signed, `done:<hash>` after success, `failed:<nonce>` when it cannot land.
   * The marker makes the faucet pay each exploit once per token, across instances.
   */
  private async fundOne(
    ctx: Ctx,
    p: { zk: ZkConfig; relay: ZkRelayConfig; faucet: Keypair; token: string; exploit: string; amount: bigint; seq?: bigint },
  ): Promise<RelayTx & { nextSeq?: bigint }> {
    const { store } = this.deps;
    const id = `zk-fund:${p.zk.claimerId}:${p.exploit}:${p.token}`;
    const lease = await this.lease(ctx, id);
    if (lease.kind !== 'mine') {
      return { status: lease.kind === 'done' ? 'ALREADY_DONE' : 'PENDING', txHash: lease.txHash, ledger: null };
    }
    let held = lease.value;
    const move = async (to: string) => {
      if (await store.swap(id, held, to)) held = to;
    };
    const track: Tracker = {
      signed: (hash) => move(`sent:${hash}`),
      settled: (hash, ok) => move(ok ? `done:${hash}` : `failed:${crypto.randomUUID()}`),
    };
    let s: Sent;
    try {
      s = await this.send(ctx, {
        signer: p.faucet,
        op: new Contract(p.token).call('transfer', addr(p.faucet.publicKey()), addr(p.exploit), nativeToScVal(p.amount, { type: 'i128' })),
        label: 'transfer',
        endpoint: 'fund',
        violations: (auth) => faucetAuthViolations(auth, { token: p.token, from: p.faucet.publicKey(), to: p.exploit, amount: p.amount }),
        relay: p.relay,
        seq: p.seq,
        track,
      });
    } catch (err) {
      // Refused before signing: nothing can land, so the next request may try again.
      if (held === lease.value) await move(`failed:${crypto.randomUUID()}`);
      throw err;
    }
    return { ...this.result(s), nextSeq: s.status === 'SUCCESS' ? s.seq + 1n : undefined };
  }

  private async lease(ctx: Ctx, id: string): Promise<{ kind: 'mine'; value: string } | { kind: 'done' | 'pending'; txHash: string | null }> {
    const { store } = this.deps;
    const mine = `sending:${crypto.randomUUID()}`;
    if (await store.claim(id, mine)) return { kind: 'mine', value: mine };
    const m = await store.read(id);
    const busy = new PublicError(409, 'FUND_IN_PROGRESS', 'this exploit is being funded, retry in a minute');
    if (!m) throw busy;
    const [state, rest = ''] = splitOnce(m.value);
    const stale = this.now() - m.at.getTime() >= STALE_MS;
    if (state === 'done') return { kind: 'done', txHash: rest };
    if (state === 'sent') {
      const st = await this.txStatus(ctx, rest);
      if (st.status === 'SUCCESS') {
        await store.swap(id, m.value, `done:${rest}`);
        return { kind: 'done', txHash: rest };
      }
      if (st.status === 'NOT_FOUND' && !stale) return { kind: 'pending', txHash: rest };
    } else if (state === 'sending' && !stale) {
      throw busy;
    }
    if (await store.swap(id, m.value, mine)) return { kind: 'mine', value: mine };
    throw busy;
  }

  async claim(input: ClaimInput): Promise<ClaimResult> {
    const { zk, relay, relayer } = this.on();
    if (input.proof.length !== PROOF_BYTES) throw new PublicError(400, 'BAD_REQUEST', `proof must be ${PROOF_BYTES} bytes`);
    if (input.publicInputs.length !== PUBLIC_INPUTS_BYTES) throw mapped(CLAIMER_PUBLIC[300]!);
    const f = publicFields(input.publicInputs);
    if (f.some((x) => BigInt(`0x${x}`) >= BN254_R)) {
      throw new PublicError(400, 'BAD_REQUEST', 'every public input must be a canonical BN254 field element');
    }
    // The claimer recomputes these three; checking first costs no RPC call.
    if (f[2] !== addressField(input.recipient)) throw mapped(CLAIMER_PUBLIC[305]!);
    if (f[3] !== addressField(zk.tripwireId)) throw mapped(CLAIMER_PUBLIC[306]!);
    const [hi, lo] = wasmLimbs(input.wasmHash);
    if (f[4] !== hi || f[5] !== lo) throw mapped(CLAIMER_PUBLIC[307]!);
    return this.guard('claim', async () => {
      const ctx = this.ctx();
      await this.scope(ctx, zk);
      const s = await this.send(ctx, {
        signer: relayer,
        op: new Contract(zk.claimerId).call(
          'claim_anon',
          xdr.ScVal.scvBytes(Buffer.from(input.proof)),
          xdr.ScVal.scvBytes(Buffer.from(input.publicInputs)),
          addr(input.recipient),
          bytes32(input.wasmHash),
        ),
        label: 'claim_anon',
        endpoint: 'claim',
        violations: this.relayed(zk, relayer),
        relay,
      });
      return { ...this.result(s), envelopeBytes: s.envelopeBytes };
    });
  }

  private async txStatus(ctx: Ctx, hash: string): Promise<TxView> {
    const r = await withRetry(() => ctx.rpc.getTransaction(hash), RETRY);
    const status = r.status === rpc.Api.GetTransactionStatus.SUCCESS ? 'SUCCESS' : r.status === rpc.Api.GetTransactionStatus.FAILED ? 'FAILED' : 'NOT_FOUND';
    return { txHash: hash, status, ledger: 'ledger' in r && typeof r.ledger === 'number' ? r.ledger : null };
  }

  /** Any tx's status, so the web can finish a PENDING relay call. */
  async tx(hash: string): Promise<TxView> {
    if (!this.zk) throw new PublicError(404, 'NOT_DEPLOYED', 'ZK claims are not configured: set ZK_CLAIMER_ID and ZK_TRIPWIRE_ID');
    return this.guard('tx', () => this.txStatus(this.ctx(), hash));
  }
}

const xlm = (stroops: bigint) => (Number(stroops) / 1e7).toFixed(2);

function splitOnce(v: string): [string, string?] {
  const i = v.indexOf(':');
  return i < 0 ? [v] : [v.slice(0, i), v.slice(i + 1)];
}
