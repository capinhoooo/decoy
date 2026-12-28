import { describe, expect, it } from 'vitest'
import {
  eventDetail,
  formatMillions,
  formatPercent,
  parseNullifierInput,
  parseNullifierResponse,
  parseZk,
  recorded,
  recordedNullifier,
  recordedView,
  selectZk,
  used,
} from '@/lib/zk'

const H = 'a'.repeat(64)
const C = `C${'A'.repeat(55)}`
const G = `G${'B'.repeat(55)}`

const liveBody = () => ({
  deployed: true,
  network: 'testnet',
  claimer: C,
  tripwire: C,
  decoy: C,
  production: [C],
  status: { state: 'Armed', reason: null, by: null, ledger: null },
  versions: [1, 1],
  tree: { depth: 20, nextIndex: 0, latestRoot: null },
  events: [],
  claims: [],
  limits: {
    claimInstructions: null,
    instructionLimit: 400_000_000,
    envelopeBytes: null,
    feeChargedStroops: null,
  },
})

describe('nullifier input', () => {
  it('accepts 64 hex and folds case and whitespace', () => {
    const r = parseNullifierInput(`  ${'AB'.repeat(32)}\n`)
    expect(r).toEqual({ ok: true, hash: 'ab'.repeat(32) })
  })
  it('rejects empty, short, long and non-hex input', () => {
    for (const v of [
      '',
      '   ',
      'abc',
      'a'.repeat(63),
      'a'.repeat(65),
      'g'.repeat(64),
    ]) {
      expect(parseNullifierInput(v).ok).toBe(false)
    }
  })
  it('rejects path and markup tricks', () => {
    for (const v of [
      `${H}/../x`,
      `${H}?a=1`,
      `0x${'a'.repeat(62)}`,
      `${H}"><script>`,
    ]) {
      expect(parseNullifierInput(v).ok).toBe(false)
    }
  })
})

describe('nullifier response', () => {
  it('answers only for the hash that was asked', () => {
    expect(
      parseNullifierResponse({ nullifierHash: H, spent: true }, H),
    ).toEqual({
      nullifierHash: H,
      spent: true,
    })
    expect(
      parseNullifierResponse({ nullifierHash: 'b'.repeat(64), spent: true }, H),
    ).toBeNull()
    expect(
      parseNullifierResponse({ nullifierHash: H, spent: 'yes' }, H),
    ).toBeNull()
    expect(parseNullifierResponse(null, H)).toBeNull()
  })
})

describe('GET /v1/zk parsing', () => {
  it('accepts the contract shape and strips the deployed flag', () => {
    const r = parseZk(liveBody())
    expect(r.ok).toBe(true)
    if (r.ok) expect('deployed' in r.view).toBe(false)
  })
  it('accepts the tripwire freeze reasons the backend sends', () => {
    for (const reason of ['Claimed', 'Breach']) {
      const body = { ...liveBody(), status: { state: 'Frozen', reason, by: C, ledger: 1 } }
      expect(parseZk(body).ok).toBe(true)
    }
    const bad = { ...liveBody(), status: { state: 'Frozen', reason: 'Paused', by: C, ledger: 1 } }
    expect(parseZk(bad).ok).toBe(false)
  })
  it('accepts a fleet with no decoy yet', () => {
    expect(parseZk({ ...liveBody(), decoy: null }).ok).toBe(true)
  })
  it('reads a not-deployed reply', () => {
    expect(parseZk({ deployed: false })).toEqual({
      ok: false,
      reason: 'not-deployed',
    })
  })
  it('rejects malformed ids, hashes and states', () => {
    const bad = [
      { ...liveBody(), claimer: 'not-an-id' },
      {
        ...liveBody(),
        status: { state: 'Broken', reason: null, by: null, ledger: null },
      },
      { ...liveBody(), tree: { depth: 20, nextIndex: 0, latestRoot: 'xyz' } },
      {
        ...liveBody(),
        claims: [
          {
            txHash: H,
            nullifierHash: 'short',
            recipient: G,
            wasmHash: H,
            ledger: 1,
            ts: 't',
            spent: true,
          },
        ],
      },
      { ...liveBody(), versions: ['1'] },
      'html',
      null,
    ]
    for (const b of bad)
      expect(parseZk(b)).toEqual({ ok: false, reason: 'invalid' })
  })
  it('keeps events with kinds it does not know', () => {
    const body = {
      ...liveBody(),
      events: [
        { id: 'e', kind: 'future', data: {}, ledger: 1, txHash: H, ts: 't' },
      ],
    }
    const r = parseZk(body)
    expect(r.ok && r.view.events[0]?.kind).toBe('future')
  })
})

describe('fallback selection', () => {
  it('uses live state when the body is valid', () => {
    const d = selectZk({ ok: true, json: liveBody() })
    expect(d.source).toBe('live')
    expect(d.reason).toBeUndefined()
  })
  it('falls back to the recorded run when the API is unreachable', () => {
    const d = selectZk({ ok: false, reason: 'offline' })
    expect(d).toMatchObject({ source: 'recorded', reason: 'offline' })
    expect(d.view.claimer).toBe(recorded.contracts.claimer)
  })
  it('falls back when the API says nothing is deployed', () => {
    expect(selectZk({ ok: true, json: { deployed: false } })).toMatchObject({
      source: 'recorded',
      reason: 'not-deployed',
    })
  })
  it('falls back on an off-contract body', () => {
    expect(selectZk({ ok: true, json: { deployed: true } })).toMatchObject({
      source: 'recorded',
      reason: 'invalid',
    })
  })
})

describe('recorded view', () => {
  const view = recordedView()
  it('round-trips through the live schema', () => {
    const r = parseZk({ deployed: true, ...view })
    expect(r.ok).toBe(true)
  })
  it('describes the frozen fleet and the claim', () => {
    expect(view.status).toMatchObject({
      state: 'Frozen',
      reason: 'Claimed',
      by: recorded.contracts.claimer,
    })
    expect(view.versions).toEqual([99, 99, 99])
    expect(view.tree).toMatchObject({
      depth: 20,
      nextIndex: 3,
      latestRoot: recorded.zk.root,
    })
    expect(view.claims).toHaveLength(1)
    expect(view.claims[0]).toMatchObject({
      spent: true,
      recipient: recorded.zk.recipient,
    })
    expect(view.events.map((e) => e.kind)).toEqual([
      'committed',
      'committed',
      'committed',
      'announced',
      'anon_claimed',
    ])
  })
  it('matches the measured numbers', () => {
    expect(view.limits).toMatchObject({
      claimInstructions: 117_838_752,
      instructionLimit: 400_000_000,
      envelopeBytes: 10328,
      feeChargedStroops: '110745',
    })
  })
  it('carries no XDR and no account roles', () => {
    const raw = JSON.stringify(recorded)
    expect(raw).not.toMatch(/envelopeXdr|resultXdr|resultMetaXdr|"accounts"/)
  })
  it('knows the recorded nullifiers and nothing else', () => {
    expect(recordedNullifier(recorded.zk.nullifierHash)).toBe(true)
    expect(recordedNullifier(H)).toBe(false)
  })
})

describe('display helpers', () => {
  it('summarises events by kind', () => {
    expect(
      eventDetail({ kind: 'committed', data: { index: 1 } }),
    ).toMatchObject({ value: 'Leaf 1' })
    expect(
      eventDetail({ kind: 'announced', data: { wasmHash: H } }),
    ).toMatchObject({ value: H, type: 'hash' })
    expect(
      eventDetail({ kind: 'anon_claimed', data: { recipient: G } }),
    ).toMatchObject({ value: G, type: 'address' })
    expect(eventDetail({ kind: 'weird', data: { index: { x: 1 } } })).toEqual({
      label: 'weird',
    })
  })
  it('formats the limits', () => {
    expect(formatMillions(117_972_828)).toBe('118.0M')
    expect(formatPercent(used(117_972_828, 400_000_000))).toBe('29.5%')
    expect(used(5, 0)).toBe(0)
    expect(used(500, 100)).toBe(1)
  })
})
