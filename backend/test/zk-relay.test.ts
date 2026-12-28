import { describe, expect, test } from 'bun:test';
import {
  Account,
  Address,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  contract,
  hash as sha256,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import zkProofs from '../../proofs/zk.json';
import type { ZkConfig } from '../src/config.ts';
import { PublicError } from '../src/lib/errors.ts';
import { createLogger } from '../src/lib/logger.ts';
import { faucetAuthViolations, relayerAuthViolations } from '../src/lib/stellar/auth-guard.ts';
import {
  FUND_MAX_STROOPS,
  PROOF_BYTES,
  RPC_BUDGET,
  ZkRelayService,
  addressField,
  budgeted,
  publicFields,
  wasmLimbs,
  type RelayStore,
} from '../src/services/zk-relay.ts';
import { capturingLogger, contractId } from './helpers.ts';

const C = zkProofs.contracts;
const CLAIMER = C.claimer;
const TRIPWIRE = C.tripwire;
const DECOY = C.decoy;
const ZKA = C.tokens.ZKA;
const ZKB = C.tokens.ZKB;
const WASM = zkProofs.wasm.exploit_demo;
const EXPLOIT = C.exploit;
const OTHER_HASH = '12'.repeat(32);
const RESERVES = { a: 1_000n * 10_000_000n, b: 2_000n * 10_000_000n };
const { NULL_ACCOUNT } = contract;

const relayer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 31));
const faucet = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 32));

const zkConfig = (relay: Partial<NonNullable<ZkConfig['relay']>> | null = {}): ZkConfig => ({
  claimerId: CLAIMER,
  tripwireId: TRIPWIRE,
  startLedger: null,
  relay:
    relay === null
      ? null
      : {
          relayerSecret: relayer.secret(),
          faucetSecret: faucet.secret(),
          dailyCap: 50,
          maxFeeStroops: 100n * 10_000_000n,
          ...relay,
        },
});

/** The recorded testnet claim_anon: its proof, public inputs, recipient and Wasm hash. */
function recordedClaim() {
  const t = zkProofs.transactions.find((x) => x.label === 'claim_anon')!;
  const tx = TransactionBuilder.fromXDR(t.envelopeXdr, Networks.TESTNET) as Transaction;
  const op = tx.operations[0] as unknown as { func: xdr.HostFunction };
  const args = (op.func as unknown as { invokeContract: xdr.InvokeContractArgs }).invokeContract.args;
  return {
    proof: Buffer.from(scValToNative(args[0]!) as Uint8Array),
    publicInputs: Buffer.from(scValToNative(args[1]!) as Uint8Array),
    recipient: String(scValToNative(args[2]!)),
    wasmHash: Buffer.from(scValToNative(args[3]!) as Uint8Array).toString('hex'),
  };
}

type ReadFn = (args: xdr.ScVal[]) => xdr.ScVal;
interface WriteSim {
  error?: string;
  auth?: xdr.SorobanAuthorizationEntry[];
  fee?: number;
}

const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
const addrVal = (a: string) => new Address(a).toScVal();
const hexOf = (v: xdr.ScVal) => Buffer.from(scValToNative(v) as Uint8Array).toString('hex');

/** Just enough of rpc.Server: the claimer, the ZK tripwire, its decoy and the two test tokens. */
class FakeChain {
  calls: string[] = [];
  seq = 500n;
  announced = new Map<string, number>();
  exploits = new Map<string, string>([[WASM, EXPLOIT]]);
  claimerTripwire = TRIPWIRE;
  reserves = { ...RESERVES };
  balances = new Map<string, bigint>();
  entries = new Map<string, xdr.LedgerEntryData>();
  writeSims: Record<string, WriteSim> = {};
  /** Every simulated write: method and contract, in order. */
  writes: { fn: string; contract: string | null; source: string; args: xdr.ScVal[] }[] = [];
  sent: Transaction[] = [];
  sends: ('PENDING' | 'ERROR' | 'TRY_AGAIN_LATER' | 'DUPLICATE')[] = [];
  sendError = 'txBadSeq';
  polls: ('SUCCESS' | 'FAILED' | 'NOT_FOUND')[] = [];
  applyTransfers = true;

  reads: Record<string, ReadFn> = {
    [`${CLAIMER}.tripwire`]: () => addrVal(this.claimerTripwire),
    [`${CLAIMER}.announced_at`]: ([h]) => {
      const at = this.announced.get(hexOf(h!));
      return at === undefined ? xdr.ScVal.scvVoid() : xdr.ScVal.scvU32(at);
    },
    [`${CLAIMER}.exploit_of`]: ([h]) => addrVal(this.exploitOf(hexOf(h!))),
    [`${TRIPWIRE}.fleet`]: () => xdr.ScVal.scvVec([addrVal(DECOY), addrVal(contractId(60))]),
    [`${DECOY}.state`]: () => xdr.ScVal.scvVec([i128(this.reserves.a), i128(this.reserves.b), i128(1n)]),
    [`${DECOY}.tokens`]: () => xdr.ScVal.scvVec([addrVal(ZKA), addrVal(ZKB)]),
    [`${ZKA}.balance`]: ([a]) => i128(this.balances.get(`${ZKA}:${String(scValToNative(a!))}`) ?? 0n),
    [`${ZKB}.balance`]: ([a]) => i128(this.balances.get(`${ZKB}:${String(scValToNative(a!))}`) ?? 0n),
  };

  exploitOf(h: string): string {
    return this.exploits.get(h) ?? contractId(Number.parseInt(h.slice(0, 2), 16));
  }

  deployed(exploit: string, wasmHash: string) {
    const key = new xdr.LedgerKeyContractData({
      contract: new Address(exploit).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    });
    this.entries.set(
      xdr.LedgerKey.contractData(key).toXDR('base64'),
      xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract: new Address(exploit).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent,
          val: xdr.ScVal.scvContractInstance(
            new xdr.ScContractInstance({
              executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHash, 'hex')),
              storage: null,
            } as never),
          ),
        } as never),
      ),
    );
  }

  uploaded(wasmHash: string) {
    const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') }));
    this.entries.set(
      key.toXDR('base64'),
      xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({ ext: xdr.ContractCodeEntryExt.v0(), hash: Buffer.from(wasmHash, 'hex'), code: Buffer.alloc(8) } as never),
      ),
    );
  }

  async getAccount(pk: string) {
    this.calls.push('getAccount');
    return new Account(pk, this.seq.toString());
  }

  async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    this.calls.push('getLedgerEntries');
    const entries = keys.flatMap((k) => {
      const val = this.entries.get(k.toXDR('base64'));
      return val ? [{ key: k, val, liveUntilLedgerSeq: 9_999_999 }] : [];
    });
    return { entries, latestLedger: 100 };
  }

  async simulateTransaction(tx: Transaction) {
    this.calls.push('simulateTransaction');
    const op = tx.operations[0] as unknown as { func: { type: string; invokeContract?: xdr.InvokeContractArgs; wasm?: Buffer } };
    const ic = op.func.invokeContract;
    const fn = ic ? ic.functionName.toString() : 'upload';
    const target = ic ? Address.fromScAddress(ic.contractAddress).toString() : null;
    const args = ic?.args ?? [];
    if (tx.source === NULL_ACCOUNT) {
      const read = this.reads[`${target}.${fn}`];
      if (!read) return { _parsed: true, id: '1', latestLedger: 100, events: [], error: `no fake for ${target}.${fn}` };
      return ok(read(args));
    }
    this.writes.push({ fn, contract: target, source: tx.source, args });
    const o = this.writeSims[fn] ?? {};
    if (o.error) return { _parsed: true, id: '1', latestLedger: 100, events: [], error: o.error };
    let retval: xdr.ScVal = xdr.ScVal.scvVoid();
    let auth: xdr.SorobanAuthorizationEntry[] = [];
    if (fn === 'announce' || fn === 'deploy_exploit') retval = addrVal(this.exploitOf(hexOf(args[0]!)));
    if (fn === 'transfer') auth = [transferAuth(target!, args)];
    return ok(retval, o.auth ?? auth, o.fee);
  }

  async sendTransaction(tx: Transaction) {
    this.calls.push('sendTransaction');
    this.sent.push(tx);
    const status = this.sends.shift() ?? 'PENDING';
    const hash = Buffer.from(tx.hash()).toString('hex');
    if (status === 'ERROR') {
      const errorResult = new xdr.TransactionResult({
        feeCharged: 100n,
        result: (xdr.TransactionResultResult as unknown as Record<string, () => unknown>)[this.sendError]!(),
        ext: xdr.TransactionResultExt.v0(),
      } as never);
      return { status, hash, latestLedger: 100, latestLedgerCloseTime: 0, errorResult };
    }
    if (status === 'PENDING' && this.applyTransfers) this.apply(tx);
    return { status, hash, latestLedger: 100, latestLedgerCloseTime: 0 };
  }

  private apply(tx: Transaction) {
    const ic = (tx.operations[0] as unknown as { func: { invokeContract?: xdr.InvokeContractArgs } }).func.invokeContract;
    if (!ic || ic.functionName.toString() !== 'transfer') return;
    const token = Address.fromScAddress(ic.contractAddress).toString();
    const to = String(scValToNative(ic.args[1]!));
    const k = `${token}:${to}`;
    this.balances.set(k, (this.balances.get(k) ?? 0n) + BigInt(scValToNative(ic.args[2]!) as bigint));
  }

  async getTransaction(hash: string) {
    this.calls.push('getTransaction');
    const status = this.polls.shift() ?? 'SUCCESS';
    if (status === 'NOT_FOUND') return { status, txHash: hash, latestLedger: 100 };
    return { status, txHash: hash, ledger: 101, latestLedger: 101 };
  }

  count(m: string) {
    return this.calls.filter((c) => c === m).length;
  }
}

function ok(retval: xdr.ScVal, auth: xdr.SorobanAuthorizationEntry[] = [], fee = 5_000) {
  return {
    _parsed: true,
    id: '1',
    latestLedger: 100,
    events: [],
    minResourceFee: String(fee),
    transactionData: new SorobanDataBuilder().setResources(1_000, 100, 100).setResourceFee(0),
    result: { auth, retval },
  };
}

/** What the host records for `token.transfer(from, ...)` sent by `from` itself. */
function transferAuth(token: string, args: xdr.ScVal[], sub: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(token).toScAddress(), functionName: 'transfer', args }),
      ),
      subInvocations: sub,
    }),
  });
}

const addressCreds = (who: string) =>
  xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: new Address(who).toScAddress(),
      nonce: 1n,
      signatureExpirationLedger: 0,
      signature: xdr.ScVal.scvVoid(),
    }),
  );

/** In-memory RelayStore with Postgres' semantics: create fails on an existing id, swap compares. */
class MemStore implements RelayStore {
  rows = new Map<string, { value: string; at: Date; n: number }>();
  constructor(private readonly now: () => number) {}
  async count(key: string) {
    const r = this.rows.get(key) ?? { value: '', at: new Date(this.now()), n: 0 };
    r.n++;
    this.rows.set(key, r);
    return r.n;
  }
  async claim(id: string, value: string) {
    if (this.rows.has(id)) return false;
    this.rows.set(id, { value, at: new Date(this.now()), n: 0 });
    return true;
  }
  async read(id: string) {
    const r = this.rows.get(id);
    return r ? { value: r.value, at: r.at } : null;
  }
  async swap(id: string, from: string, to: string) {
    const r = this.rows.get(id);
    if (!r || r.value !== from) return false;
    this.rows.set(id, { ...r, value: to, at: new Date(this.now()) });
    return true;
  }
  fund(token: string, exploit = EXPLOIT) {
    return this.rows.get(`zk-fund:${CLAIMER}:${exploit}:${token}`)?.value ?? null;
  }
}

function setup(o: { relay?: Partial<NonNullable<ZkConfig['relay']>> | null; zk?: ZkConfig | null; log?: ReturnType<typeof capturingLogger>['log'] } = {}) {
  const chain = new FakeChain();
  let t = Date.parse('2026-12-28T12:00:00Z');
  const now = () => t;
  const store = new MemStore(now);
  const svc = new ZkRelayService(o.zk === undefined ? zkConfig(o.relay) : o.zk, {
    server: chain as unknown as rpc.Server,
    passphrase: Networks.TESTNET,
    store,
    log: o.log ?? createLogger('silent'),
    now,
    sleep: async (ms) => {
      t += ms;
    },
  });
  return { chain, store, svc, advance: (ms: number) => (t += ms) };
}

const err = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(PublicError);
  return e as PublicError;
};

describe('circuit encodings match the recorded testnet claim', () => {
  const c = recordedClaim();
  const f = publicFields(c.publicInputs);

  test('the proof and public inputs have the verifier sizes', () => {
    expect(c.proof.length).toBe(PROOF_BYTES);
    expect(c.publicInputs.length).toBe(192);
    expect(f[1]).toBe(zkProofs.zk.nullifierHash);
    expect(f[0]).toBe(zkProofs.zk.root);
  });

  test('recipient and tripwire fields are sha256 of the address ScVal with the top byte cleared', () => {
    expect(c.recipient).toBe(zkProofs.zk.recipient);
    expect(f[2]).toBe(addressField(c.recipient));
    expect(f[3]).toBe(addressField(TRIPWIRE));
  });

  test('the Wasm hash splits into two 128-bit limbs', () => {
    expect(c.wasmHash).toBe(WASM);
    expect([f[4], f[5]]).toEqual(wasmLimbs(WASM));
  });
});

describe('auth guards', () => {
  test('the faucet guard accepts the recorded testnet funding auth and nothing else', () => {
    const t = zkProofs.transactions.find((x) => x.label === 'fund exploit ZKA')!;
    const tx = TransactionBuilder.fromXDR(t.envelopeXdr, Networks.TESTNET) as Transaction;
    const auth = (tx.operations[0] as unknown as { auth: xdr.SorobanAuthorizationEntry[] }).auth;
    const want = { token: ZKA, from: zkProofs.accounts.admin, to: EXPLOIT, amount: RESERVES.a };
    expect(faucetAuthViolations(auth, want)).toEqual([]);
    expect(faucetAuthViolations(auth, { ...want, amount: RESERVES.a + 1n })[0]).toContain('not the expected transfer');
    expect(faucetAuthViolations(auth, { ...want, token: ZKB })[0]).toContain('not the expected transfer');
    expect(faucetAuthViolations([...auth, ...auth], want)[0]).toContain('expected one auth entry');
    const nested = transferAuth(ZKA, [addrVal(want.from), addrVal(EXPLOIT), i128(RESERVES.a)], [
      transferAuth(ZKB, [addrVal(want.from), addrVal(EXPLOIT), i128(1n)]).rootInvocation,
    ]);
    expect(faucetAuthViolations([nested], want)[0]).toContain('sub-invocation');
  });

  test('the relayer guard refuses the relayer, source-account and foreign credentials', () => {
    const inv = transferAuth(ZKA, [addrVal(relayer.publicKey()), addrVal(EXPLOIT), i128(1n)]).rootInvocation;
    const entry = (c: xdr.SorobanCredentials) => new xdr.SorobanAuthorizationEntry({ credentials: c, rootInvocation: inv });
    const pk = relayer.publicKey();
    expect(relayerAuthViolations([], CLAIMER, pk)).toEqual([]);
    expect(relayerAuthViolations([entry(addressCreds(pk))], CLAIMER, pk)[0]).toContain('for the relayer');
    expect(relayerAuthViolations([entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount())], CLAIMER, pk)[0]).toContain('source-account');
    expect(relayerAuthViolations([entry(addressCreds(contractId(70)))], CLAIMER, pk)[0]).toContain('not the claimer');
    expect(relayerAuthViolations([entry(addressCreds(CLAIMER))], CLAIMER, pk)).toEqual([]);
  });
});

describe('feature switch', () => {
  test('no relayer key: every relay step is 404 NOT_ENABLED and no RPC call is made', async () => {
    const { svc, chain } = setup({ relay: null });
    const c = recordedClaim();
    for (const p of [
      svc.announce(WASM),
      svc.upload(new Uint8Array(16)),
      svc.deploy(WASM),
      svc.fund(EXPLOIT),
      svc.claim(c),
    ]) {
      const e = await err(p);
      expect([e.statusCode, e.code]).toEqual([404, 'NOT_ENABLED']);
    }
    expect(chain.calls).toEqual([]);
    expect((await svc.tx('ab'.repeat(32))).status).toBe('SUCCESS');
  });

  test('no ZK config at all: tx lookups are 404 NOT_DEPLOYED', async () => {
    const { svc } = setup({ zk: null });
    expect((await err(svc.tx('ab'.repeat(32)))).code).toBe('NOT_DEPLOYED');
    expect((await err(svc.announce(WASM))).code).toBe('NOT_ENABLED');
  });

  test('no faucet key: only fund is off', async () => {
    const { svc, chain } = setup({ relay: { faucetSecret: null } });
    expect((await err(svc.fund(EXPLOIT))).code).toBe('NOT_ENABLED');
    chain.announced.set(WASM, 90);
    expect((await svc.announce(WASM)).status).toBe('ALREADY_DONE');
  });
});

describe('announce', () => {
  test('simulates, then sends claimer.announce from the relayer and returns the exploit address', async () => {
    const { svc, chain } = setup();
    const r = await svc.announce(WASM);
    expect(r).toMatchObject({ status: 'SUCCESS', ledger: 101, exploit: EXPLOIT });
    expect(r.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(chain.writes).toHaveLength(1);
    expect(chain.writes[0]).toMatchObject({ fn: 'announce', contract: CLAIMER, source: relayer.publicKey() });
    expect(hexOf(chain.writes[0]!.args[0]!)).toBe(WASM);
    expect(chain.sent[0]!.source).toBe(relayer.publicKey());
    expect(r.txHash).toBe(Buffer.from(chain.sent[0]!.hash()).toString('hex'));
    // tripwire, announced_at, getAccount, simulate, send, one poll.
    expect(chain.calls.length).toBe(6);
  });

  test('an announced hash returns the existing exploit and sends nothing', async () => {
    const { svc, chain } = setup();
    chain.announced.set(WASM, 6_482_400);
    expect(await svc.announce(WASM)).toEqual({ status: 'ALREADY_DONE', txHash: null, ledger: null, exploit: EXPLOIT });
    expect(chain.sent).toEqual([]);
  });

  test('NoUsableRoot (#313) is a 409 with a clear message, and nothing is sent', async () => {
    const { svc, chain } = setup();
    chain.writeSims.announce = { error: 'HostError: Error(Contract, #313)' };
    const e = await err(svc.announce(WASM));
    expect([e.statusCode, e.code]).toEqual([409, 'ZK_NO_USABLE_ROOT']);
    expect(e.message).toContain('commit a note at least one ledger before announcing');
    expect(chain.sent).toEqual([]);
  });

  test('a claimer that hunts on another tripwire is refused before any write', async () => {
    const { svc, chain } = setup();
    chain.claimerTripwire = contractId(77);
    const e = await err(svc.announce(WASM));
    expect([e.statusCode, e.code]).toEqual([502, 'ZK_MISCONFIGURED']);
    expect(chain.writes).toEqual([]);
  });
});

describe('upload', () => {
  const wasm = Buffer.concat([Buffer.from('0061736d01000000', 'hex'), Buffer.from('exploit body')]);
  const wasmHash = Buffer.from(sha256(wasm)).toString('hex');

  test('refused before the announcement, so the hash is never revealed', async () => {
    const { svc, chain } = setup();
    const e = await err(svc.upload(wasm));
    expect([e.statusCode, e.code]).toEqual([409, 'ZK_NOT_ANNOUNCED']);
    expect(chain.writes).toEqual([]);
    expect(chain.sent).toEqual([]);
  });

  test('after the announcement it uploads exactly these bytes from the relayer', async () => {
    const { svc, chain } = setup();
    chain.announced.set(wasmHash, 90);
    const r = await svc.upload(wasm);
    expect(r).toMatchObject({ status: 'SUCCESS', wasmHash });
    expect(chain.writes.map((w) => w.fn)).toEqual(['upload']);
    const op = chain.sent[0]!.operations[0] as unknown as { func: { wasm: Buffer } };
    expect(Buffer.from(op.func.wasm).equals(wasm)).toBe(true);
  });

  test('an uploaded Wasm is ALREADY_DONE without a transaction', async () => {
    const { svc, chain } = setup();
    chain.announced.set(wasmHash, 90);
    chain.uploaded(wasmHash);
    expect((await svc.upload(wasm)).status).toBe('ALREADY_DONE');
    expect(chain.sent).toEqual([]);
  });

  test('not a Wasm module, too short or over 64 KiB: 400 before any RPC call', async () => {
    const { svc, chain } = setup();
    const big = Buffer.concat([wasm, Buffer.alloc(64 * 1024)]);
    for (const w of [Buffer.from('not wasm at all'), Buffer.alloc(4), big]) {
      expect((await err(svc.upload(w))).statusCode).toBe(400);
    }
    expect(chain.calls).toEqual([]);
  });
});

describe('deploy', () => {
  test('not announced: 409, nothing sent', async () => {
    const { svc, chain } = setup();
    expect((await err(svc.deploy(WASM))).code).toBe('ZK_NOT_ANNOUNCED');
    expect(chain.sent).toEqual([]);
  });

  test('announced but not uploaded: 409 WASM_NOT_UPLOADED', async () => {
    const { svc, chain } = setup();
    chain.announced.set(WASM, 90);
    expect((await err(svc.deploy(WASM))).code).toBe('WASM_NOT_UPLOADED');
    expect(chain.sent).toEqual([]);
  });

  test('sends claimer.deploy_exploit, and a deployed exploit is ALREADY_DONE', async () => {
    const { svc, chain } = setup();
    chain.announced.set(WASM, 90);
    chain.uploaded(WASM);
    const r = await svc.deploy(WASM);
    expect(r).toMatchObject({ status: 'SUCCESS', exploit: EXPLOIT });
    expect(chain.writes.map((w) => [w.fn, w.contract])).toEqual([['deploy_exploit', CLAIMER]]);
    chain.deployed(EXPLOIT, WASM);
    expect(await svc.deploy(WASM)).toEqual({ status: 'ALREADY_DONE', txHash: null, ledger: null, exploit: EXPLOIT });
    expect(chain.sent).toHaveLength(1);
  });
});

describe('fund (testnet faucet)', () => {
  function ready() {
    const s = setup();
    s.chain.announced.set(WASM, 90);
    s.chain.deployed(EXPLOIT, WASM);
    return s;
  }

  test("transfers the decoy's reserves in both tokens from the faucet, each under the exact auth", async () => {
    const { svc, chain, store } = ready();
    const r = await svc.fund(EXPLOIT);
    expect(r.status).toBe('SUCCESS');
    expect(r.transfers.map((t) => [t.token, t.amount, t.status])).toEqual([
      [ZKA, RESERVES.a.toString(), 'SUCCESS'],
      [ZKB, RESERVES.b.toString(), 'SUCCESS'],
    ]);
    expect(chain.writes.map((w) => [w.fn, w.contract, w.source])).toEqual([
      ['transfer', ZKA, faucet.publicKey()],
      ['transfer', ZKB, faucet.publicKey()],
    ]);
    // The second transfer reuses the next sequence number instead of reading the account again.
    expect(chain.sent.map((t) => t.sequence)).toEqual(['501', '502']);
    expect(r.txHashes).toEqual(chain.sent.map((t) => Buffer.from(t.hash()).toString('hex')));
    expect(chain.count('getAccount')).toBe(1);
    expect(store.fund(ZKA)).toStartWith('done:');
    expect(store.fund(ZKB)).toStartWith('done:');
    // tripwire, instance, announced_at, exploit_of, fleet, state, tokens, 2 balances,
    // then getAccount, simulate, send, poll and simulate, send, poll.
    expect(chain.calls.length).toBe(16);
  });

  test('funding again is ALREADY_DONE: by balance, and by marker once the exploit spent it', async () => {
    const { svc, chain } = ready();
    await svc.fund(EXPLOIT);
    const again = await svc.fund(EXPLOIT);
    expect(again.status).toBe('ALREADY_DONE');
    expect(again.transfers.map((t) => t.txHash)).toEqual([null, null]);
    expect(again.txHashes).toEqual([]);
    chain.balances.clear();
    const drained = await svc.fund(EXPLOIT);
    expect(drained.status).toBe('ALREADY_DONE');
    expect(drained.transfers.every((t) => t.txHash?.length === 64)).toBe(true);
    expect(chain.sent).toHaveLength(2);
  });

  test('two concurrent requests send each transfer once', async () => {
    const { svc, chain } = ready();
    chain.applyTransfers = false;
    const rs = await Promise.allSettled([svc.fund(EXPLOIT), svc.fund(EXPLOIT)]);
    expect(chain.sent).toHaveLength(2);
    expect(new Set(chain.sent.map((t) => Buffer.from(t.hash()).toString('hex'))).size).toBe(2);
    const refused = rs.filter((r) => r.status === 'rejected');
    for (const r of refused) expect((r.reason as PublicError).code).toBe('FUND_IN_PROGRESS');
  });

  test('an exploit the claimer did not deploy for an announced hash is refused', async () => {
    const { svc, chain } = ready();
    const stranger = contractId(88);
    chain.deployed(stranger, WASM);
    expect((await err(svc.fund(stranger))).code).toBe('NOT_CLAIMER_EXPLOIT');
    expect((await err(svc.fund(contractId(89)))).code).toBe('NOT_CLAIMER_EXPLOIT');
    chain.announced.clear();
    expect((await err(svc.fund(EXPLOIT))).code).toBe('NOT_CLAIMER_EXPLOIT');
    expect(chain.writes).toEqual([]);
  });

  test('a simulation asking for more than the exact transfer is refused, and a later request may retry', async () => {
    const { svc, chain, store } = ready();
    const extra = transferAuth(ZKA, [addrVal(faucet.publicKey()), addrVal(EXPLOIT), i128(RESERVES.a * 2n)]);
    chain.writeSims.transfer = { auth: [extra] };
    const e = await err(svc.fund(EXPLOIT));
    expect([e.statusCode, e.code]).toEqual([422, 'RELAY_REFUSED']);
    expect(chain.sent).toEqual([]);
    expect(store.fund(ZKA)).toStartWith('failed:');
    delete chain.writeSims.transfer;
    expect((await svc.fund(EXPLOIT)).status).toBe('SUCCESS');
  });

  test('reserves above the faucet limit, or none, are refused', async () => {
    const a = ready();
    a.chain.reserves.a = FUND_MAX_STROOPS + 1n;
    expect((await err(a.svc.fund(EXPLOIT))).code).toBe('FUND_LIMIT');
    const b = ready();
    b.chain.reserves.b = 0n;
    expect((await err(b.svc.fund(EXPLOIT))).code).toBe('DECOY_EMPTY');
    expect([...a.chain.sent, ...b.chain.sent]).toEqual([]);
  });

  test('a first transfer still in flight leaves the second NOT_SENT; the next call finishes it', async () => {
    const { svc, chain, store } = ready();
    chain.applyTransfers = false;
    chain.polls = Array(20).fill('NOT_FOUND');
    const first = await svc.fund(EXPLOIT);
    expect(first.status).toBe('PENDING');
    expect(first.transfers.map((t) => t.status)).toEqual(['PENDING', 'NOT_SENT']);
    expect(store.fund(ZKA)).toStartWith('sent:');
    chain.polls = [];
    chain.balances.set(`${ZKA}:${EXPLOIT}`, RESERVES.a);
    chain.applyTransfers = true;
    const second = await svc.fund(EXPLOIT);
    expect(second.transfers.map((t) => t.status)).toEqual(['ALREADY_DONE', 'SUCCESS']);
    expect(chain.sent.map((t) => Buffer.from(t.hash()).toString('hex').slice(0, 8))).toHaveLength(2);
  });

  test('a sent transfer that never landed is retried once it is past its time bound', async () => {
    const { svc, chain, store, advance } = ready();
    chain.applyTransfers = false;
    chain.polls = Array(20).fill('NOT_FOUND');
    await svc.fund(EXPLOIT);
    chain.polls = ['NOT_FOUND'];
    // Still fresh: reported as pending, not resent.
    expect((await svc.fund(EXPLOIT)).transfers[0]!.status).toBe('PENDING');
    advance(61_000);
    chain.polls = ['NOT_FOUND'];
    chain.applyTransfers = true;
    const r = await svc.fund(EXPLOIT);
    expect(r.transfers[0]!.status).toBe('SUCCESS');
    expect(chain.sent).toHaveLength(3);
    expect(store.fund(ZKA)).toStartWith('done:');
  });
});

describe('claim', () => {
  test('the recorded claim is simulated and sent from the relayer, unchanged, to the configured claimer', async () => {
    const { svc, chain } = setup();
    const c = recordedClaim();
    const r = await svc.claim(c);
    expect(r).toMatchObject({ status: 'SUCCESS', ledger: 101 });
    expect(r.envelopeBytes).toBeGreaterThan(PROOF_BYTES);
    const w = chain.writes[0]!;
    expect([w.fn, w.contract, w.source]).toEqual(['claim_anon', CLAIMER, relayer.publicKey()]);
    expect(Buffer.from(scValToNative(w.args[0]!) as Uint8Array).equals(c.proof)).toBe(true);
    expect(Buffer.from(scValToNative(w.args[1]!) as Uint8Array).equals(c.publicInputs)).toBe(true);
    expect(String(scValToNative(w.args[2]!))).toBe(c.recipient);
    // tripwire, getAccount, simulate, send, one poll.
    expect(chain.calls.length).toBe(5);
  });

  test('a simulation that needs the relayer to sign is refused, nothing is sent and the cap is untouched', async () => {
    const { svc, chain, store } = setup();
    const inv = transferAuth(ZKA, [addrVal(relayer.publicKey()), addrVal(EXPLOIT), i128(1n)]).rootInvocation;
    for (const creds of [addressCreds(relayer.publicKey()), xdr.SorobanCredentials.sorobanCredentialsSourceAccount()]) {
      chain.writeSims.claim_anon = { auth: [new xdr.SorobanAuthorizationEntry({ credentials: creds, rootInvocation: inv })] };
      const e = await err(svc.claim(recordedClaim()));
      expect([e.statusCode, e.code]).toEqual([422, 'RELAY_REFUSED']);
    }
    expect(chain.sent).toEqual([]);
    expect([...store.rows.keys()].filter((k) => k.startsWith('zk-relay:'))).toEqual([]);
  });

  test('inputs made for another recipient, tripwire or Wasm hash are refused without an RPC call', async () => {
    const { svc, chain } = setup();
    const c = recordedClaim();
    const other = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 5)).publicKey();
    expect((await err(svc.claim({ ...c, recipient: other }))).code).toBe('ZK_RECIPIENT_MISMATCH');
    expect((await err(svc.claim({ ...c, wasmHash: OTHER_HASH }))).code).toBe('ZK_EXPLOIT_MISMATCH');
    const pi = Buffer.from(c.publicInputs);
    pi[3 * 32 + 31]! ^= 1;
    expect((await err(svc.claim({ ...c, publicInputs: pi }))).code).toBe('ZK_SCOPE_MISMATCH');
    const big = Buffer.from(c.publicInputs);
    big.fill(0xff, 0, 32);
    expect((await err(svc.claim({ ...c, publicInputs: big }))).statusCode).toBe(400);
    expect((await err(svc.claim({ ...c, proof: c.proof.subarray(1) }))).statusCode).toBe(400);
    expect((await err(svc.claim({ ...c, publicInputs: c.publicInputs.subarray(32) }))).code).toBe('ZK_INVALID_PUBLIC_INPUTS');
    expect(chain.calls).toEqual([]);
  });

  test('claimer and tripwire codes map to clear public errors', async () => {
    const cases: [string, number, string][] = [
      ['HostError: Error(Contract, #308)', 409, 'ZK_NULLIFIER_USED'],
      ['HostError: Error(Contract, #309)', 422, 'ZK_PROOF_REJECTED'],
      ['HostError: Error(Contract, #302)', 409, 'ZK_UNKNOWN_ROOT'],
      ['HostError: Error(Contract, #304)', 409, 'ZK_ROOT_TOO_NEW'],
      ['HostError: Error(Contract, #1)', 409, 'FLEET_NOT_ARMED'],
      ['HostError: Error(Contract, #18)', 409, 'NOT_FIRST_COMMIT'],
      ['HostError: Error(Contract, #4)', 422, 'CONTRACT_REJECTED'],
      ['HostError: Error(Budget, ExceededLimit)', 422, 'SIMULATION_FAILED'],
    ];
    for (const [error, status, code] of cases) {
      const { svc, chain } = setup();
      chain.writeSims.claim_anon = { error };
      const e = await err(svc.claim(recordedClaim()));
      expect([e.statusCode, e.code]).toEqual([status, code]);
      expect(chain.sent).toEqual([]);
    }
  });

  test('a fee above the cap is refused before signing', async () => {
    const { svc, chain } = setup({ relay: { maxFeeStroops: 10_000_000n } });
    chain.writeSims.claim_anon = { fee: 20_000_000 };
    const e = await err(svc.claim(recordedClaim()));
    expect([e.statusCode, e.code]).toEqual([422, 'FEE_TOO_HIGH']);
    expect(chain.sent).toEqual([]);
  });

  test('a tx still unconfirmed at the deadline is PENDING with its hash; FAILED names the hash', async () => {
    const a = setup();
    a.chain.polls = Array(30).fill('NOT_FOUND');
    const r = await a.svc.claim(recordedClaim());
    expect(r.status).toBe('PENDING');
    expect(r.ledger).toBeNull();
    expect(r.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.chain.calls.length).toBeLessThanOrEqual(RPC_BUDGET);
    const b = setup();
    b.chain.polls = ['FAILED'];
    const e = await err(b.svc.claim(recordedClaim()));
    expect(e.message).toContain(Buffer.from(b.chain.sent[0]!.hash()).toString('hex'));
  });

  test('send errors: a sequence clash is a retryable 503, other rejections a 502', async () => {
    const a = setup();
    a.chain.sends = ['ERROR'];
    expect((await err(a.svc.claim(recordedClaim()))).code).toBe('RELAYER_BUSY');
    const b = setup();
    b.chain.sends = ['ERROR'];
    b.chain.sendError = 'txInsufficientBalance';
    expect((await err(b.svc.claim(recordedClaim()))).code).toBe('RELAYER_UNAVAILABLE');
    const c = setup();
    c.chain.sends = ['ERROR'];
    c.chain.sendError = 'txMalformed';
    expect((await err(c.svc.claim(recordedClaim()))).code).toBe('SUBMIT_REJECTED');
  });

  test('logs never carry the proof, the public inputs or a key', async () => {
    const { log, lines } = capturingLogger();
    const ok1 = setup({ log });
    const c = recordedClaim();
    await ok1.svc.claim(c);
    const bad = setup({ log });
    bad.chain.writeSims.claim_anon = { error: `HostError: Error(Contract, #309)\nEvent log: ${c.proof.toString('hex')}` };
    await bad.svc.claim(c).catch(() => undefined);
    const refused = setup({ log });
    refused.chain.writeSims.claim_anon = {
      auth: [new xdr.SorobanAuthorizationEntry({ credentials: addressCreds(relayer.publicKey()), rootInvocation: transferAuth(ZKA, []).rootInvocation })],
    };
    await refused.svc.claim(c).catch(() => undefined);
    const dump = JSON.stringify(lines);
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [
      c.proof.toString('hex').slice(0, 64),
      c.proof.toString('base64').slice(0, 64),
      c.publicInputs.toString('hex').slice(0, 64),
      relayer.secret(),
      faucet.secret(),
    ]) {
      expect(dump).not.toContain(secret);
    }
  });
});

describe('daily cap and request budget', () => {
  test('each endpoint stops at its daily cap, counted before sending, and resets the next UTC day', async () => {
    const { svc, chain, advance } = setup({ relay: { dailyCap: 2 } });
    await svc.announce('01'.repeat(32));
    await svc.announce('02'.repeat(32));
    const e = await err(svc.announce('03'.repeat(32)));
    expect([e.statusCode, e.code]).toEqual([429, 'DAILY_CAP_REACHED']);
    expect(chain.sent).toHaveLength(2);
    // Another endpoint has its own count.
    expect((await svc.claim(recordedClaim())).status).toBe('SUCCESS');
    advance(24 * 3_600_000);
    expect((await svc.announce('04'.repeat(32))).status).toBe('SUCCESS');
  });

  test('a spent RPC budget refuses further calls without reaching the server', async () => {
    const calls: string[] = [];
    const server = { getLatestLedger: async () => (calls.push('x'), { sequence: 1 }) } as unknown as rpc.Server;
    const b = budgeted(server, 2);
    await b.server.getLatestLedger();
    await b.server.getLatestLedger();
    expect(b.left()).toBe(0);
    expect(() => b.server.getLatestLedger()).toThrow('used up its RPC calls');
    expect(calls).toHaveLength(2);
  });

  // The table in backend/README.md#zk-relayer: calls after the once-per-process scope check.
  test('RPC calls per endpoint match the documented table and stay inside the Workers budget', async () => {
    const wasm = Buffer.concat([Buffer.from('0061736d01000000', 'hex'), Buffer.from('x')]);
    const wasmHash = Buffer.from(sha256(wasm)).toString('hex');
    type Path = 'done' | 'sent' | 'pending';
    const measure = async (path: Path, prep: (c: FakeChain) => void, run: (s: ZkRelayService) => Promise<unknown>) => {
      const s = setup();
      prep(s.chain);
      if (path === 'pending') s.chain.polls = Array(100).fill('NOT_FOUND');
      // Warm the once-per-process scope check, so the count is one request in a warm process.
      await (s.svc as unknown as { scope: (ctx: unknown, zk: ZkConfig) => Promise<void> }).scope(
        (s.svc as unknown as { ctx: () => unknown }).ctx(),
        zkConfig(),
      );
      s.chain.calls = [];
      await run(s.svc);
      return s.chain.calls.length;
    };
    const announced = (h: string) => (c: FakeChain) => void c.announced.set(h, 90);
    const table: Record<string, Partial<Record<Path, number>>> = {
      announce: {
        done: await measure('done', announced(WASM), (s) => s.announce(WASM)),
        sent: await measure('sent', () => {}, (s) => s.announce(WASM)),
        pending: await measure('pending', () => {}, (s) => s.announce(WASM)),
      },
      upload: {
        done: await measure('done', (c) => (c.announced.set(wasmHash, 90), c.uploaded(wasmHash)), (s) => s.upload(wasm)),
        sent: await measure('sent', announced(wasmHash), (s) => s.upload(wasm)),
        pending: await measure('pending', announced(wasmHash), (s) => s.upload(wasm)),
      },
      deploy: {
        done: await measure('done', (c) => (c.announced.set(WASM, 90), c.uploaded(WASM), c.deployed(EXPLOIT, WASM)), (s) => s.deploy(WASM)),
        sent: await measure('sent', (c) => (c.announced.set(WASM, 90), c.uploaded(WASM)), (s) => s.deploy(WASM)),
        pending: await measure('pending', (c) => (c.announced.set(WASM, 90), c.uploaded(WASM)), (s) => s.deploy(WASM)),
      },
      fund: {
        done: await measure(
          'done',
          (c) => (c.announced.set(WASM, 90), c.deployed(EXPLOIT, WASM), c.balances.set(`${ZKA}:${EXPLOIT}`, RESERVES.a), c.balances.set(`${ZKB}:${EXPLOIT}`, RESERVES.b)),
          (s) => s.fund(EXPLOIT),
        ),
        sent: await measure('sent', (c) => (c.announced.set(WASM, 90), c.deployed(EXPLOIT, WASM)), (s) => s.fund(EXPLOIT)),
        pending: await measure('pending', (c) => (c.announced.set(WASM, 90), c.deployed(EXPLOIT, WASM)), (s) => s.fund(EXPLOIT)),
      },
      claim: {
        sent: await measure('sent', () => {}, (s) => s.claim(recordedClaim())),
        pending: await measure('pending', () => {}, (s) => s.claim(recordedClaim())),
      },
      tx: { done: await measure('done', () => {}, (s) => s.tx('ab'.repeat(32))) },
    };
    expect(table).toEqual({
      announce: { done: 2, sent: 5, pending: 17 },
      upload: { done: 2, sent: 6, pending: 18 },
      deploy: { done: 3, sent: 7, pending: 19 },
      fund: { done: 8, sent: 15, pending: 24 },
      claim: { sent: 4, pending: 16 },
      tx: { done: 1 },
    });
    for (const row of Object.values(table)) for (const n of Object.values(row)) expect(n + 1).toBeLessThanOrEqual(RPC_BUDGET);
  });
});
