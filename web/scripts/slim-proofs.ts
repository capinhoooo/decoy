// Copies ../proofs/testnet.json into src/data without XDR so the bundle stays small.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = resolve(import.meta.dir, '../../proofs/testnet.json')
const out = resolve(import.meta.dir, '../src/data/proofs.slim.json')

if (!existsSync(src)) {
  if (existsSync(out)) process.exit(0)
  throw new Error(`missing ${src}`)
}

const proofs = JSON.parse(readFileSync(src, 'utf8')) as {
  transactions: Record<string, unknown>[]
}
for (const tx of proofs.transactions) {
  delete tx.envelopeXdr
  delete tx.resultXdr
  delete tx.resultMetaXdr
}
writeFileSync(out, JSON.stringify(proofs, null, 1) + '\n')
