import { describe, expect, it } from 'vitest'
import {
  STORAGE_KEY,
  clearFlow,
  currentStep,
  initialFlow,
  loadFlow,
  reduceFlow,
  saveFlow,
  stepDone,
  unlocked,
} from '@/lib/zk/flow'

const h = (c: string) => c.repeat(64)

function memory() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  }
}

const exploit = {
  origin: 'fresh' as const,
  name: 'x',
  size: 10,
  wasmHash: h('a'),
  wasmB64: 'AA==',
}
const note = { nullifier: h('1'), secret: h('2'), leaf: h('3') }

describe('stepper state', () => {
  it('starts at the exploit and advances as steps complete', () => {
    let s = initialFlow
    expect(currentStep(s)).toBe('exploit')
    s = reduceFlow(s, { exploit })
    expect(currentStep(s)).toBe('note')
    s = reduceFlow(s, { note })
    expect(currentStep(s)).toBe('commit')
    expect(unlocked(s, 'commit')).toBe(true)
    expect(unlocked(s, 'announce')).toBe(false)
  })

  it('a new note or exploit drops everything built on the old one', () => {
    let s = reduceFlow(reduceFlow(initialFlow, { exploit }), { note })
    s = reduceFlow(s, { commit: { txHash: h('c'), ledger: 5 } })
    expect(
      reduceFlow(s, { note: { ...note, leaf: h('9') } }).commit,
    ).toBeUndefined()
    expect(reduceFlow(s, { note: { ...note, leaf: h('9') } }).exploit).toEqual(
      exploit,
    )
    expect(reduceFlow(s, { exploit }).note).toBeUndefined()
  })

  it('resumes from sessionStorage after a reload', () => {
    const store = memory()
    const s = reduceFlow(reduceFlow(initialFlow, { exploit }), { note })
    expect(saveFlow(store, s)).toBe(true)
    const back = loadFlow(store)
    expect(back).toEqual(s)
    expect(currentStep(back)).toBe('commit')
    expect(stepDone(back, 'note')).toBe(true)
  })

  it('discards corrupt, foreign or malformed stored state', () => {
    for (const raw of [
      '{',
      'null',
      '{"v":2}',
      JSON.stringify({ v: 1, note: { nullifier: 'zz' } }),
    ]) {
      const store = memory()
      store.setItem(STORAGE_KEY, raw)
      expect(loadFlow(store)).toEqual(initialFlow)
    }
  })

  it('survives missing or full storage', () => {
    expect(loadFlow(undefined)).toEqual(initialFlow)
    expect(saveFlow(undefined, initialFlow)).toBe(false)
    const full = {
      ...memory(),
      setItem: () => {
        throw new Error('quota')
      },
    }
    expect(saveFlow(full, initialFlow)).toBe(false)
  })

  it('clears on start over', () => {
    const store = memory()
    saveFlow(store, reduceFlow(initialFlow, { exploit }))
    clearFlow(store)
    expect(loadFlow(store)).toEqual(initialFlow)
  })

  it('finishes when the claim is recorded', () => {
    let s = initialFlow
    s = reduceFlow(s, { exploit })
    s = reduceFlow(s, { note })
    s = reduceFlow(s, { commit: { txHash: h('c'), ledger: 1 } })
    s = reduceFlow(s, {
      announce: { txHash: null, exploit: `C${'A'.repeat(55)}` },
    })
    s = reduceFlow(s, { upload: { txHash: null } })
    s = reduceFlow(s, { deploy: { txHash: null } })
    s = reduceFlow(s, { fund: { txHashes: [] } })
    s = reduceFlow(s, {
      recipient: {
        address: `G${'A'.repeat(55)}`,
        secret: null,
        existedBefore: false,
      },
    })
    expect(currentStep(s)).toBe('prove')
    s = reduceFlow(s, {
      proof: {
        proofB64: 'AA==',
        publicInputs: h('0') + '0'.repeat(320),
        nullifierHash: h('4'),
        root: h('5'),
        anonymitySet: 3,
        proveMs: 400,
      },
    })
    expect(currentStep(s)).toBe('claim')
    s = reduceFlow(s, { claim: { txHash: h('d'), ledger: 9 } })
    expect(currentStep(s)).toBeNull()
  })
})
