import type { Proofs, TxProof } from '@/lib/types'
import slim from '@/data/proofs.slim.json'

// Built from ../proofs/testnet.json by scripts/slim-proofs.ts, without XDR.
export const staticProofs = slim as unknown as Proofs

export type Phase = 'deploy' | 'demo' | 'patch' | 'drill'

export const phaseTitles: Record<Phase, string> = {
  deploy: 'Deploy',
  demo: 'Demo',
  patch: 'Patch',
  drill: 'Drills',
}

// Phases are contiguous in the recorded order; the first label of each starts it.
const starts: Array<[RegExp, Phase]> = [
  [/^commit/, 'demo'],
  [/^propose_patch/, 'patch'],
  [/^(drill|standalone)/, 'drill'],
]

export function groupByPhase(
  txs: Array<TxProof>,
): Record<Phase, Array<TxProof>> {
  const out: Record<Phase, Array<TxProof>> = {
    deploy: [],
    demo: [],
    patch: [],
    drill: [],
  }
  let phase: Phase = 'deploy'
  for (const tx of txs) {
    const hit = starts.find(([re]) => re.test(tx.label))
    if (hit) phase = hit[1]
    out[phase].push(tx)
  }
  return out
}
