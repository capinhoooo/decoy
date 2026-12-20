// Proves the browser tx path on a live fleet: friendbot-funded random key, simulate only, never submit.
import { Keypair, TransactionBuilder, Networks } from '@stellar/stellar-sdk'
import { fetchCommitment } from '../src/lib/api'
import { decodeError, localErrorMap } from '../src/lib/errors'
import { readExploitHash, tripwireId } from '../src/lib/rpc'
import { fundWithFriendbot, prepareCall, readBalance } from '../src/lib/tx'
import { staticProofs } from '../src/lib/proofs'

const kp = Keypair.random()
await fundWithFriendbot(kp.publicKey())
console.log('funded', kp.publicKey(), 'balance', await readBalance(kp.publicKey()))

const pool1 = staticProofs.contracts.production[0] as string
const show = (label: string, p: Awaited<ReturnType<typeof prepareCall>>) => {
  if (p.ok) {
    const tx = TransactionBuilder.fromXDR(p.xdr, Networks.TESTNET)
    const op = tx.operations[0]
    console.log(`${label}: OK fee=${p.fee} ops=${tx.operations.length} type=${op?.type} xdrLen=${p.xdr.length}`)
  } else {
    console.log(`${label}: ${p.reason} -> ${decodeError(p.error, localErrorMap).message}`)
  }
}

show('poke pool1', await prepareCall(kp.publicKey(), { method: 'poke', args: [{ t: 'address', v: pool1 }] }))
show('bump', await prepareCall(kp.publicKey(), { method: 'bump', args: [] }))
show('trip_breach pool1', await prepareCall(kp.publicKey(), { method: 'trip_breach', args: [{ t: 'address', v: pool1 }] }))

const exploit = staticProofs.demo.exploit
const wasm = await readExploitHash(exploit)
console.log('exploit wasm hash', wasm)
if (wasm.ok) {
  const salt = 'ab'.repeat(32)
  const c = await fetchCommitment(kp.publicKey(), exploit, salt)
  console.log('commitment', c.data.commitment, 'committedAt', c.data.committedAt, 'via', c.source)
  show(
    'commit',
    await prepareCall(kp.publicKey(), {
      method: 'commit',
      args: [
        { t: 'address', v: kp.publicKey() },
        { t: 'bytes', v: c.data.commitment },
        { t: 'bytes', v: wasm.hash },
      ],
    }),
  )
  show(
    'claim without commit',
    await prepareCall(kp.publicKey(), {
      method: 'claim',
      args: [
        { t: 'address', v: kp.publicKey() },
        { t: 'address', v: exploit },
        { t: 'bytes', v: salt },
      ],
    }),
  )
}
console.log('tripwire', tripwireId, '(nothing was submitted)')
