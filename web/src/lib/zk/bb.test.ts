// The browser prover module on bb.js's Wasm backend (the code the worker runs), against the
// claimer's fixtures and the recorded testnet run.
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import type { CompiledCircuit, InputMap } from '@noir-lang/noir_js'
import circuit from '@/data/anon_claim.json'
import { Prover, addressField, fromHex, witnessInputs } from '@/lib/zk/bb'
import { SRS_SHA256 } from '@/lib/zk/assets'
import { sha256Hex, toHex } from '@/lib/zk/bytes'
import { SAMPLE, sampleClaim } from '@/lib/zk/sample'
import { testnetRun } from '@/lib/zk/testnet-run'

const file = (p: string) => new Uint8Array(readFileSync(p))
const FIXTURES = '../zk/anon_claim_contract/fixtures'

let prover: Prover
beforeAll(async () => {
  prover = await Prover.create(circuit as unknown as CompiledCircuit, {
    wasm: true,
    threads: 1,
    srs: {
      g1Compressed: file('public/zk/srs-g1.dat'),
      g2: file('public/zk/srs-g2.dat'),
    },
  })
}, 120_000)
afterAll(() => prover.destroy())

function parseToml(s: string): InputMap {
  const out: InputMap = {}
  for (const line of s.split('\n')) {
    const m = /^(\w+) = (.*)$/.exec(line)
    if (m) out[m[1]] = JSON.parse(m[2])
  }
  return out
}

describe('pinned assets', () => {
  it('serves the SRS the code pins', async () => {
    expect(await sha256Hex(file('public/zk/srs-g1.dat'))).toBe(SRS_SHA256.g1)
    expect(await sha256Hex(file('public/zk/srs-g2.dat'))).toBe(SRS_SHA256.g2)
  })

  it('serves the bb Wasm bb.js 6.1.0 would inline', () => {
    const src = readFileSync(
      'node_modules/@aztec-foundation/bb.js/dest/browser/barretenberg_wasm/fetch_code/browser/barretenberg.js',
      'utf8',
    )
    const inlined = Buffer.from(
      /base64,([A-Za-z0-9+/=]+)/.exec(src)?.[1] ?? '',
      'base64',
    )
    expect(
      Buffer.from(file('public/zk/barretenberg.wasm.gz')).equals(inlined),
    ).toBe(true)
    expect(gunzipSync(inlined).length).toBe(18_150_008)
  })

  it('bundles the circuit whose verification key the claimer compiles in', async () => {
    const vk = await prover.verificationKey()
    expect(vk.length).toBe(1888)
    expect(Buffer.from(vk).equals(Buffer.from(file(`${FIXTURES}/vk`)))).toBe(
      true,
    )
  })
})

describe('sample claim', () => {
  it('builds the witness zk/anon_claim/Prover.toml records, field for field', async () => {
    const { note, leaves } = await sampleClaim(
      prover.hasher,
      file('public/zk/reference-exploit.wasm'),
    )
    const w = await witnessInputs(prover.hasher, {
      leaves,
      index: SAMPLE.hunterIndex,
      note,
      recipient: SAMPLE.recipient,
      tripwire: SAMPLE.tripwire,
    })
    expect(w.inputs).toEqual(
      parseToml(readFileSync('../zk/anon_claim/Prover.toml', 'utf8')),
    )
    expect(Object.keys(w.inputs)).toEqual([
      'root',
      'nullifier_hash',
      'recipient',
      'tripwire',
      'wasm_hi',
      'wasm_lo',
      'nullifier',
      'secret',
      'path_siblings',
      'path_bits',
    ])
  })

  it('proves with the bb CLI layout and the fixture public inputs, and verifies', async () => {
    const { note, leaves } = await sampleClaim(
      prover.hasher,
      file('public/zk/reference-exploit.wasm'),
    )
    const w = await witnessInputs(prover.hasher, {
      leaves,
      index: SAMPLE.hunterIndex,
      note,
      recipient: SAMPLE.recipient,
      tripwire: SAMPLE.tripwire,
    })
    const p = await prover.prove(w.inputs)
    expect(p.proof.length).toBe(7616)
    expect(p.publicInputs.length).toBe(192)
    expect(
      Buffer.from(p.publicInputs).equals(
        Buffer.from(file(`${FIXTURES}/public_inputs`)),
      ),
    ).toBe(true)
    expect(await prover.verify(p)).toBe(true)
    const bad = p.proof.slice()
    bad[3808] = bad[3808] ^ 1
    expect(
      await prover
        .verify({ proof: bad, publicInputs: p.publicInputs })
        .catch(() => false),
    ).toBe(false)
  }, 60_000)

  it('refuses a note that is not the leaf at that index', async () => {
    const { note, leaves } = await sampleClaim(
      prover.hasher,
      file('public/zk/reference-exploit.wasm'),
    )
    await expect(
      witnessInputs(prover.hasher, {
        leaves,
        index: 1,
        note,
        recipient: SAMPLE.recipient,
        tripwire: SAMPLE.tripwire,
      }),
    ).rejects.toThrow('not the leaf at index 1')
  })
})

describe('recorded testnet run (proofs/zk.json)', () => {
  const run = testnetRun(JSON.parse(readFileSync('../proofs/zk.json', 'utf8')))
  const pi = (i: number) =>
    toHex(run.claimPublicInputs.subarray(i * 32, i * 32 + 32))

  it('recomputes the 3 roots the claimer recorded', async () => {
    expect(run.commits.map((c) => c.index)).toEqual([0, 1, 2])
    const roots = await prover.hasher.roots(
      run.commits.map((c) => fromHex(c.leaf)),
    )
    expect(roots.map(toHex)).toEqual(run.commits.map((c) => c.root))
    expect(toHex(roots[2] as Uint8Array)).toBe(pi(0))
  })

  it('encodes the recipient and tripwire like claim_anon did', async () => {
    expect(toHex(await addressField(run.recipient))).toBe(pi(2))
    expect(toHex(await addressField(run.tripwire))).toBe(pi(3))
    // A throwaway account encodes to a canonical 248 bit field.
    const f = await addressField(Keypair.random().publicKey())
    expect(f[0]).toBe(0)
  })
})
