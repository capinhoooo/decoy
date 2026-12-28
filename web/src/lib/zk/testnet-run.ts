// Decodes proofs/zk.json (the recorded testnet run) for tests; no network.
import {
  Networks,
  TransactionBuilder,
  humanizeEvents,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { toHex } from '@/lib/zk/bytes'

interface Proofs {
  contracts: { tripwire: string }
  zk: { recipient: string; claimTx: string }
  transactions: Array<{
    label: string
    hash: string
    resultMetaXdr: string
    envelopeXdr: string
  }>
}

export function testnetRun(proofs: Proofs) {
  const commits: Array<{ index: number; leaf: string; root: string }> = []
  let claimPublicInputs: Uint8Array | undefined
  for (const t of proofs.transactions) {
    if (t.label.startsWith('commit')) {
      const meta = xdr.TransactionMeta.fromXDR(t.resultMetaXdr, 'base64')
      if (meta.type !== 'v4') throw new Error('unexpected meta version')
      for (const e of humanizeEvents(
        meta.v4.operations.flatMap((op) => op.events),
      )) {
        if (String(e.topics[0]) !== 'committed') continue
        const v = e.data as {
          index: number
          leaf: Uint8Array
          root: Uint8Array
        }
        commits.push({
          index: Number(v.index),
          leaf: toHex(v.leaf),
          root: toHex(v.root),
        })
      }
    }
    if (t.hash === proofs.zk.claimTx) {
      const tx = TransactionBuilder.fromXDR(
        t.envelopeXdr,
        Networks.TESTNET,
      ) as unknown as {
        operations: Array<{
          func: { invokeContract: { args: Array<xdr.ScVal> } }
        }>
      }
      const args = tx.operations[0]?.func.invokeContract.args ?? []
      claimPublicInputs = new Uint8Array(scValToNative(args[1]) as Uint8Array)
    }
  }
  if (!claimPublicInputs) throw new Error('no claim_anon envelope')
  return {
    tripwire: proofs.contracts.tripwire,
    recipient: proofs.zk.recipient,
    commits: commits.sort((a, b) => a.index - b.index),
    claimPublicInputs,
  }
}
