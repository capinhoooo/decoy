// Browser transaction helper. Builds and simulates here; signing happens only in the wallet.
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { server, tripwireId } from '@/lib/rpc'

export type ArgSpec = { t: 'address'; v: string } | { t: 'bytes'; v: string }

export interface CallSpec {
  /** Defaults to the tripwire. */
  contract?: string
  method: string
  args: Array<ArgSpec>
}

export type Prepared =
  | { ok: true; xdr: string; result: unknown; fee: string }
  | { ok: false; reason: 'no-account' | 'sim-error'; error: string }

const HEX = /^[0-9a-f]*$/i

function toScVal(a: ArgSpec): xdr.ScVal {
  if (a.t === 'address') return new Address(a.v).toScVal()
  if (!HEX.test(a.v) || a.v.length % 2 !== 0)
    throw new Error('bytes argument must be hex')
  return nativeToScVal(Buffer.from(a.v, 'hex'))
}

/** Simulates a tripwire call from `source` and returns the assembled, unsigned XDR. */
export async function prepareCall(
  source: string,
  spec: CallSpec,
): Promise<Prepared> {
  if (!StrKey.isValidEd25519PublicKey(source)) {
    return { ok: false, reason: 'sim-error', error: 'Connect a G... account.' }
  }
  let account
  try {
    account = await server.getAccount(source)
  } catch {
    return {
      ok: false,
      reason: 'no-account',
      error: 'Account not found on testnet.',
    }
  }
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      new Contract(spec.contract ?? tripwireId).call(
        spec.method,
        ...spec.args.map(toScVal),
      ),
    )
    // Long enough for a human to read the wallet prompt and type a password.
    .setTimeout(1800)
    .build()
  const sim = await server.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(sim))
    return { ok: false, reason: 'sim-error', error: sim.error }
  const built = rpc.assembleTransaction(tx, sim).build()
  return {
    ok: true,
    xdr: built.toXDR(),
    result: sim.result ? scValToNative(sim.result.retval) : undefined,
    fee: built.fee,
  }
}

export interface Sent {
  hash: string
  ledger: number
  status: 'SUCCESS' | 'FAILED'
}

export async function sendSigned(signedXdr: string): Promise<Sent> {
  const tx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET)
  const sent = await server.sendTransaction(tx)
  if (sent.status === 'ERROR') {
    // The result code (tx_bad_seq, tx_too_late, tx_insufficient_fee...) is what tells a user what to do.
    const detail = JSON.stringify(sent.errorResult ?? null, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    )
    const code = /"(tx_[a-z_]+)"/.exec(detail)?.[1] ?? /"result":\{"([a-z_]+)"/.exec(detail)?.[1]
    console.error('sendTransaction rejected', detail)
    throw new Error(`The network rejected the transaction${code ? ` (${code})` : ''}.`)
  }
  const res = await server.pollTransaction(sent.hash, {
    attempts: 30,
    sleepStrategy: rpc.LinearSleepStrategy,
  })
  if (res.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
    throw new Error(`Transaction ${sent.hash} was not found after waiting.`)
  }
  return {
    hash: sent.hash,
    ledger: res.ledger,
    status:
      res.status === rpc.Api.GetTransactionStatus.SUCCESS
        ? 'SUCCESS'
        : 'FAILED',
  }
}

/** Native balance in stroops, or null when the account does not exist. */
export async function readBalance(address: string): Promise<string | null> {
  if (!StrKey.isValidEd25519PublicKey(address)) return null
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(address).xdrPublicKey(),
    }),
  )
  const res = await server.getLedgerEntries(key)
  for (const e of res.entries) {
    if (e.val.type === 'account') return e.val.account.balance.toString()
  }
  return null
}

export async function fundWithFriendbot(address: string): Promise<void> {
  if (!StrKey.isValidEd25519PublicKey(address))
    throw new Error('Not a G... account')
  await server.fundAddress(address)
}
