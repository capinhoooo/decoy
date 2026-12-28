// Copies ../proofs/*.json into src/data without XDR so the bundle stays small.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const proofsDir = resolve(import.meta.dir, '../../proofs')
const dataDir = resolve(import.meta.dir, '../src/data')

type Tx = Record<string, unknown>
const stripXdr = (tx: Tx) => {
  delete tx.envelopeXdr
  delete tx.resultXdr
  delete tx.resultMetaXdr
}

function slim(name: string, outName: string, edit: (proofs: Record<string, unknown>) => void) {
  const src = resolve(proofsDir, `${name}.json`)
  const out = resolve(dataDir, `${outName}.slim.json`)
  if (!existsSync(src)) {
    if (existsSync(out)) return
    throw new Error(`missing ${src}`)
  }
  const proofs = JSON.parse(readFileSync(src, 'utf8')) as Record<
    string,
    unknown
  >
  edit(proofs)
  writeFileSync(out, JSON.stringify(proofs, null, 1) + '\n')
}

slim('testnet', 'proofs', (p) => {
  for (const tx of p.transactions as Array<Tx>) stripXdr(tx)
})

// Keeps only what the /zk page renders: no XDR, no deployer, hunter or relayer accounts.
slim('zk', 'zk', (p) => {
  for (const tx of p.transactions as Array<Tx>) stripXdr(tx)
  // hunterRuns appears only after a `zk:claim --send`; a fresh zk:rehearsal has none.
  p.hunterRuns ??= []
  for (const run of p.hunterRuns as Array<{ claimTx: Tx }>)
    stripXdr(run.claimTx)
  delete p.accounts
  delete p.rpcUrl
})

// The anonymous claim made from the browser: only the run's own transactions, no XDR.
slim('zk-web', 'zk-web', (p) => {
  const run = (p.transactions as Array<Tx & { label: string }>).filter((t) =>
    /^(commit \(hunter|announce \(relayer|upload exploit|claimer deploys|fund exploit|claim_anon)/.test(t.label),
  )
  for (const tx of run) stripXdr(tx)
  p.transactions = run
  delete p.rpcUrl
  delete p.costs
})
