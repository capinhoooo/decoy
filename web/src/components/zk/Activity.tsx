import type { ZkView } from '@/lib/zk'
import { eventDetail } from '@/lib/zk'
import { AddressLink, Hash, TxLink } from '@/components/ui/AddressLink'
import { Pill } from '@/components/ui/Card'
import { row, tableShell, td, th } from '@/components/ui/Explore'
import { cnm } from '@/utils/style'

const n = (v: number) => v.toLocaleString('en-US')

const empty =
  'rounded-3xl bg-white p-8 text-deep shadow-[0_0_4px_rgba(11,42,61,0.12)]'

export function Events({ events }: { events: ZkView['events'] }) {
  if (events.length === 0)
    return (
      <p className={empty}>
        No events yet. The first note commit will show up here.
      </p>
    )
  const sorted = [...events].sort((a, b) => a.ledger - b.ledger)
  return (
    <div className={tableShell}>
      <table className="w-full min-w-[640px] text-left text-base">
        <caption className="sr-only">ZK claimer events, oldest first</caption>
        <thead>
          <tr>
            <th scope="col" className={th}>
              Ledger
            </th>
            <th scope="col" className={th}>
              Event
            </th>
            <th scope="col" className={th}>
              Detail
            </th>
            <th scope="col" className={cnm(th, 'text-right')}>
              Transaction
            </th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((e) => {
            const d = eventDetail(e)
            return (
              <tr key={e.id} className={row}>
                <td className={cnm(td, 'font-mono text-sm')}>{n(e.ledger)}</td>
                <td className={td}>
                  <Pill tone={e.kind === 'anon_claimed' ? 'abyss' : 'sky'}>
                    {d.label}
                  </Pill>
                </td>
                <td className={td}>
                  {d.value === undefined ? (
                    <span className="text-deep/60">-</span>
                  ) : d.type === 'address' ? (
                    <AddressLink value={d.value} />
                  ) : d.type === 'hash' ? (
                    <Hash value={d.value} />
                  ) : (
                    d.value
                  )}
                </td>
                <td className={cnm(td, 'text-right')}>
                  <TxLink hash={e.txHash} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function Claims({ claims }: { claims: ZkView['claims'] }) {
  if (claims.length === 0)
    return (
      <p className={empty}>
        No anonymous claims yet. The fleet is still armed.
      </p>
    )
  return (
    <div className={tableShell}>
      <table className="w-full min-w-[720px] text-left text-base">
        <caption className="sr-only">Anonymous claims</caption>
        <thead>
          <tr>
            <th scope="col" className={th}>
              Recipient
            </th>
            <th scope="col" className={th}>
              Nullifier hash
            </th>
            <th scope="col" className={th}>
              Ledger
            </th>
            <th scope="col" className={th}>
              Nullifier
            </th>
            <th scope="col" className={cnm(th, 'text-right')}>
              Transaction
            </th>
          </tr>
        </thead>
        <tbody>
          {claims.map((c) => (
            <tr key={c.txHash} className={row}>
              <td className={td}>
                <AddressLink value={c.recipient} />
              </td>
              <td className={td}>
                <Hash value={c.nullifierHash} />
              </td>
              <td className={cnm(td, 'font-mono text-sm')}>{n(c.ledger)}</td>
              <td className={td}>
                <Pill tone={c.spent ? 'abyss' : 'sky'}>
                  {c.spent ? 'Spent' : 'Unspent'}
                </Pill>
              </td>
              <td className={cnm(td, 'text-right')}>
                <TxLink hash={c.txHash} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
