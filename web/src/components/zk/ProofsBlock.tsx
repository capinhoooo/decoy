import { Link } from '@tanstack/react-router'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import { Card } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { IconDisc, row, tableShell, td, th } from '@/components/ui/Explore'
import { recorded } from '@/lib/zk'
import { cnm } from '@/utils/style'

/** The recorded ZK fleet from proofs/zk.json: contracts, headline facts and every transaction. */
export default function ProofsBlock() {
  const r = recorded
  return (
    <>
      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em]">ZK fleet</h3>
          <dl>
            <Kv label="Claimer">
              <AddressLink value={r.contracts.claimer} />
            </Kv>
            <Kv label="Tripwire">
              <AddressLink value={r.contracts.tripwire} />
            </Kv>
            <Kv label="Recipient (new account)">
              <AddressLink value={r.zk.recipient} />
            </Kv>
            <Kv label="Claim">
              <TxLink hash={r.zk.claimTx} />
            </Kv>
          </dl>
        </Card>
        <Card>
          <h3 className="mb-2 text-2xl tracking-[-0.02em]">What it shows</h3>
          <p className="mb-3">
            A Noir UltraHonk proof verified on chain by the claimer, an
            unchanged tripwire running the exploit, and the fleet frozen as
            claimed by the claimer contract. A relayer paid the fee. One
            operator played every role, so this shows the mechanics, not
            anonymity.
          </p>
          <Link
            to="/zk"
            className="text-tide underline decoration-current/30 underline-offset-4 hover:decoration-current"
          >
            Read how anonymous claims work
          </Link>
        </Card>
      </div>
      <div className={cnm(tableShell, 'mb-16')}>
        <table className="w-full min-w-[640px] text-left text-base">
          <caption className="sr-only">Recorded ZK fleet transactions</caption>
          <thead>
            <tr>
              <th scope="col" className={th}>
                Ledger
              </th>
              <th scope="col" className={th}>
                Label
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
            {r.transactions.map((t) => (
              <tr key={t.hash} className={row}>
                <td className={cnm(td, 'font-mono text-sm')}>
                  {t.ledger.toLocaleString('en-US')}
                </td>
                <td className={cnm(td, 'text-abyss')}>
                  <span className="flex items-center gap-3">
                    <IconDisc tone={t.hash === r.zk.claimTx ? 'abyss' : 'sky'}>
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
