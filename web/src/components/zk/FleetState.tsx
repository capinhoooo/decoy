import type { ZkView } from '@/lib/zk'
import type { FleetStatus } from '@/lib/types'
import { AddressLink, Hash } from '@/components/ui/AddressLink'
import { Card, Pill } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { StatusBadge } from '@/components/ui/Status'

function fleetStatus(s: ZkView['status']): FleetStatus {
  if (s.state === 'Armed') return { state: 'armed' }
  return {
    state: 'frozen',
    reason: s.reason === 'Claimed' ? 'claimed' : 'breach',
    by: s.by ?? '',
    ledger: s.ledger ?? 0,
  }
}

const n = (v: number) => v.toLocaleString('en-US')

export default function FleetState({ view }: { view: ZkView }) {
  const { status, tree } = view
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <h3 className="mb-2 text-2xl tracking-[-0.02em]">Contracts</h3>
        <dl>
          <Kv label="Claimer">
            <AddressLink value={view.claimer} />
          </Kv>
          <Kv label="Tripwire">
            <AddressLink value={view.tripwire} />
          </Kv>
          <Kv label="Decoy">
            {view.decoy ? <AddressLink value={view.decoy} /> : <span>none</span>}
          </Kv>
          {view.production.map((a, i) => (
            <Kv key={a} label={`Production ${i + 1}`}>
              <AddressLink value={a} />
            </Kv>
          ))}
        </dl>
      </Card>
      <Card>
        <h3 className="mb-2 text-2xl tracking-[-0.02em]">Fleet and notes</h3>
        <dl>
          <Kv label="Status">
            <span className="flex flex-wrap items-center gap-2 sm:justify-end">
              <StatusBadge status={fleetStatus(status)} />
              {status.reason && <Pill tone="outline">{status.reason}</Pill>}
            </span>
          </Kv>
          {status.by && (
            <Kv label={status.reason === 'Claimed' ? 'Claimed by' : 'Set by'}>
              <AddressLink value={status.by} />
            </Kv>
          )}
          {status.ledger !== null && (
            <Kv label="At ledger">{n(status.ledger)}</Kv>
          )}
          <Kv label="Pool versions">
            <span className="font-mono text-sm">
              {view.versions.join(', ') || 'none'}
            </span>
          </Kv>
          <Kv label="Notes committed">{n(tree.nextIndex)}</Kv>
          <Kv label="Tree depth">{tree.depth}</Kv>
          <Kv label="Latest root">
            {tree.latestRoot ? (
              <Hash value={tree.latestRoot} />
            ) : (
              <span className="text-deep">No notes yet</span>
            )}
          </Kv>
        </dl>
      </Card>
    </div>
  )
}
