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
      new Contract(tripwireId).call(spec.method, ...spec.args.map(toScVal)),
    )
    .setTimeout(300)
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

