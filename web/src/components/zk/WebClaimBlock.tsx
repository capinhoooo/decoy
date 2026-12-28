import { Link } from '@tanstack/react-router'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import { Card } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { IconDisc, row, tableShell, td, th } from '@/components/ui/Explore'
import web from '@/data/zk-web.slim.json'
import { cnm } from '@/utils/style'

type WebTx = { label: string; hash: string; ledger: number; status: string }

/** The anonymous claim made from the browser at /zk/claim, recorded in proofs/zk-web.json. */
export default function WebClaimBlock() {
  const run = web.webRun
  const txs = web.transactions as Array<WebTx>
  const commit = txs.find((t) => t.label.startsWith('commit'))
  return (
    <>
      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em]">
            Claimed from the browser
          </h3>
          <dl>
            <Kv label="Commit, signed in the hunter's wallet">
              {commit ? <TxLink hash={commit.hash} /> : null}
            </Kv>
            <Kv label="Claim, sent by the relayer">
              <TxLink hash={run.claimTx} />
            </Kv>
            <Kv label="Paid to (made in the browser)">
              <AddressLink value={run.recipient} />
            </Kv>
            <Kv label="Proof">
              {run.proofBytes.toLocaleString('en-US')} bytes, made in{' '}
              {run.proveMs} ms
            </Kv>
            <Kv label="Claimer">
              <AddressLink value={web.contracts.claimer} />
            </Kv>
          </dl>
        </Card>
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em]">What it shows</h3>
          <p className="mb-3">
            The note and the zero-knowledge proof were made in the page. The
            hunter signed one transaction, the commit. The relayer sent
            everything else, and the claim froze the fleet and paid 100 XLM to
            an account that had never transacted.{' '}
            <code className="font-mono text-sm">bun run verify</code> checks
            each step from{' '}
            <code className="font-mono text-sm">proofs/zk-web.json</code>.
          </p>
          <Link
            to="/zk/claim"
            className="text-tide underline decoration-current/30 underline-offset-4 hover:decoration-current"
          >
            Claim anonymously from your browser
          </Link>
        </Card>
      </div>
      <div className={cnm(tableShell, 'mb-16')}>
        <table className="w-full min-w-[640px] text-left text-base">
          <caption className="sr-only">
            Transactions of the anonymous claim made from the browser
          </caption>
          <thead>
            <tr>
              <th scope="col" className={th}>
                Ledger
              </th>
              <th scope="col" className={th}>
                Step
              </th>
              <th scope="col" className={th}>
                Status
              </th>
              <th scope="col" className={cnm(th, 'text-right')}>
                Transaction
              </th>
            </tr>
          </thead>
          <tbody>
            {txs.map((t) => (
              <tr key={t.hash} className={row}>
                <td className={cnm(td, 'font-mono text-sm')}>
                  {t.ledger.toLocaleString('en-US')}
                </td>
                <td className={cnm(td, 'text-abyss')}>
                  <span className="flex items-center gap-3">
                    <IconDisc tone={t.hash === run.claimTx ? 'abyss' : 'sky'}>
                      {t.label.slice(0, 1)}
                    </IconDisc>
                    {t.label}
                  </span>
                </td>
                <td className={td}>{t.status}</td>
                <td className={cnm(td, 'text-right')}>
                  <TxLink hash={t.hash} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
