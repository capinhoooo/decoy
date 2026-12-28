import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RelayerError,
  announce,
  claim,
  fetchAllLeaves,
  upload,
  waitForTx,
} from '@/lib/zk/relayer'

const h = (c: string) => c.repeat(64)
const C = `C${'A'.repeat(55)}`

function reply(status: number, body: unknown) {
  return vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  )
}

afterEach(() => vi.unstubAllGlobals())

const err = (e: unknown) => e as RelayerError

describe('relayer client', () => {
  it('posts JSON with the right content type and parses a 200', async () => {
    const f = reply(200, {
      status: 'SUCCESS',
      txHash: h('a'),
      ledger: 5,
      exploit: C,
    })
    vi.stubGlobal('fetch', f)
    const r = await announce(h('b'))
    expect(r.exploit).toBe(C)
    const [url, init] = f.mock.calls[0] as [URL, RequestInit]
    expect(url.pathname).toBe('/v1/zk/relay/announce')
    expect((init.headers as Record<string, string>)['content-type']).toBe(
      'application/json',
    )
    expect(JSON.parse(init.body as string)).toEqual({ wasmHash: h('b') })
    expect(init.credentials).toBe('omit')
  })

  it('treats 202 PENDING as success and ALREADY_DONE with a null hash', async () => {
    vi.stubGlobal(
      'fetch',
      reply(202, {
        status: 'PENDING',
        txHash: h('a'),
        ledger: null,
        exploit: C,
      }),
    )
    expect((await announce(h('b'))).status).toBe('PENDING')
    vi.stubGlobal(
      'fetch',
      reply(200, {
        status: 'ALREADY_DONE',
        txHash: null,
        ledger: null,
        exploit: C,
      }),
    )
    expect((await announce(h('b'))).txHash).toBeNull()
  })

  it('refuses to send a malformed hash', () => {
    expect(() => announce('ABC')).toThrow()
    expect(() => announce(h('A'))).toThrow()
  })

  it('base64 encodes the upload', async () => {
    const f = reply(200, {
      status: 'SUCCESS',
      txHash: h('a'),
      ledger: 1,
      wasmHash: h('c'),
    })
    vi.stubGlobal('fetch', f)
    await upload(new Uint8Array([0, 97, 115, 109]))
    expect(
      JSON.parse((f.mock.calls[0] as [URL, RequestInit])[1].body as string),
    ).toEqual({ wasm: 'AGFzbQ==' })
  })

  it.each([
    [404, 'NOT_ENABLED', /switched off/],
    [429, 'RATE_LIMITED', /Too many requests/],
    [429, 'DAILY_CAP_REACHED', /daily limit/],
    [
      409,
      'ZK_ROOT_TOO_NEW',
      /committed before the announcement|at or after the announcement/,
    ],
    [409, 'ZK_NULLIFIER_USED', /already claimed/],
    [422, 'ZK_PROOF_REJECTED', /rejected the proof/],
    [409, 'FLEET_NOT_ARMED', /frozen/],
    [409, 'NOT_FIRST_COMMIT', /first/],
    [503, 'RELAYER_BUSY', /busy/],
    [503, 'RELAYER_UNAVAILABLE', /unavailable/],
    [422, 'FEE_TOO_HIGH', /cap/],
  ])('maps %i %s to a readable message', async (status, code, msg) => {
    vi.stubGlobal(
      'fetch',
      reply(status, { statusCode: status, code, message: 'raw' }),
    )
    const e = err(await announce(h('b')).catch((x: unknown) => x))
    expect(e).toBeInstanceOf(RelayerError)
    expect(e.status).toBe(status)
    expect(e.code).toBe(code)
    expect(e.message).toMatch(msg)
  })

  it('reports a network failure as OFFLINE', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed')))
    expect(err(await announce(h('b')).catch((x: unknown) => x)).code).toBe(
      'OFFLINE',
    )
  })

  it('rejects an answer that is not in the documented shape', async () => {
    vi.stubGlobal('fetch', reply(200, { status: 'SUCCESS', txHash: 'nope' }))
    expect(err(await announce(h('b')).catch((x: unknown) => x)).code).toBe(
      'BAD_RESPONSE',
    )
  })

  it('sends the claim fields the API documents', async () => {
    const f = reply(200, {
      status: 'SUCCESS',
      txHash: h('a'),
      ledger: 3,
      envelopeBytes: 9000,
    })
    vi.stubGlobal('fetch', f)
    await claim({
      proof: new Uint8Array(3),
      publicInputs: 'ab'.repeat(192),
      recipient: C,
      wasmHash: h('c'),
    })
    const body = JSON.parse(
      (f.mock.calls[0] as [URL, RequestInit])[1].body as string,
    ) as Record<string, unknown>
    expect(Object.keys(body).sort()).toEqual([
      'proof',
      'publicInputs',
      'recipient',
      'wasmHash',
    ])
  })

  it('polls NOT_FOUND as pending, then returns the final status', async () => {
    const answers = ['NOT_FOUND', 'NOT_FOUND', 'SUCCESS'].map(
      (status) =>
        new Response(JSON.stringify({ txHash: h('a'), status, ledger: null })),
    )
    const f = vi.fn()
    answers.forEach((a) => f.mockResolvedValueOnce(a))
    vi.stubGlobal('fetch', f)
    expect(await waitForTx(h('a'), { intervalMs: 1, timeoutMs: 2000 })).toBe(
      'SUCCESS',
    )
    expect(f).toHaveBeenCalledTimes(3)
  })

  it('times out when the transaction never appears', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              txHash: h('a'),
              status: 'NOT_FOUND',
              ledger: null,
            }),
          ),
        ),
      ),
    )
    expect(await waitForTx(h('a'), { intervalMs: 1, timeoutMs: 30 })).toBe(
      'TIMEOUT',
    )
  })

  it('pages leaves and refuses a gap or another claimer', async () => {
    const leaf = (i: number) => ({
      index: i,
      leaf: h('1'),
      root: h('2'),
      ledger: 1,
      txHash: h('3'),
    })
    vi.stubGlobal(
      'fetch',
      reply(200, { claimer: C, leaves: [leaf(0), leaf(1)], nextIndex: 2 }),
    )
    expect(await fetchAllLeaves(C)).toHaveLength(2)
    vi.stubGlobal(
      'fetch',
      reply(200, { claimer: C, leaves: [leaf(0)], nextIndex: 5 }),
    )
    expect(err(await fetchAllLeaves(C).catch((x: unknown) => x)).code).toBe(
      'BAD_LEAVES',
    )
    vi.stubGlobal(
      'fetch',
      reply(200, { claimer: `C${'B'.repeat(55)}`, leaves: [], nextIndex: 0 }),
    )
    expect(err(await fetchAllLeaves(C).catch((x: unknown) => x)).code).toBe(
      'WRONG_CLAIMER',
    )
  })
})
