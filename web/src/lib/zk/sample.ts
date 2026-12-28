// The claimer's test sample (zk/anon_claim_contract/tests/common), also the prover self-test.
import { StrKey } from '@stellar/stellar-sdk'
import type { Bytes32, Hasher, NoteBytes } from '@/lib/zk/bb'
import { wasmHashOf } from '@/lib/zk/wasm'
import { fromHexBytes } from '@/lib/zk/bytes'

const field = (x: bigint) => {
  const b = new Uint8Array(32)
  new DataView(b.buffer).setBigUint64(24, x)
  return b
}

export const SAMPLE = {
  hunterIndex: 2,
  leaves: 5,
  recipient: StrKey.encodeContract(new Uint8Array(32).fill(0xb0) as Buffer),
  tripwire: StrKey.encodeContract(new Uint8Array(32).fill(0x7a) as Buffer),
}

/** Note and leaves of the sample claim, built from the reference exploit like `common::leaves`. */
export async function sampleClaim(
  h: Hasher,
  exploitWasm: Uint8Array,
): Promise<{ note: NoteBytes; leaves: Array<Bytes32> }> {
  const note: NoteBytes = {
    nullifier: field(0x0dec0a11f00dn),
    secret: field(0x5ec2e7babe42n),
    wasmHash: fromHexBytes(await wasmHashOf(exploitWasm)),
  }
  const leaves: Array<Bytes32> = []
  for (let i = 0; i < SAMPLE.leaves; i++) {
    if (i === SAMPLE.hunterIndex)
      leaves.push(await h.leaf(note.nullifier, note.secret, note.wasmHash))
    else
      leaves.push(
        await h.leaf(
          field(1000n + BigInt(i)),
          field(2000n + BigInt(i)),
          fromHexBytes(await wasmHashOf(new Uint8Array(7).fill(i))),
        ),
      )
  }
  return { note, leaves }
}
