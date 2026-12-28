import type { ZkView } from '@/lib/zk'
import {
  TX_SIZE_LIMIT,
  formatMillions,
  formatPercent,
  recorded,
  used,
} from '@/lib/zk'
import { formatUnits } from '@/lib/amount'
import { Card } from '@/components/ui/Card'
import { Kv } from '@/components/ui/Code'
import { row, tableShell, td, th } from '@/components/ui/Explore'
import { cnm } from '@/utils/style'

const n = (v: number) => v.toLocaleString('en-US')
const xlm = (stroops: string) => `${formatUnits(stroops, 7, 5)} XLM`

function Meter({
  label,
  value,
  limit,
  text,
}: {
  label: string
  value: number | null
  limit: number
  text: string
}) {
  const f = value === null ? 0 : used(value, limit)
  return (
    <div className="py-3">
      <div className="mb-2 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
        <span className="text-abyss">{label}</span>
        <span className="text-sm text-deep">
          {value === null
            ? 'Not measured yet'
            : `${text} (${formatPercent(f)})`}
        </span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={value ?? 0}
        className="h-3 overflow-hidden rounded-full bg-mist"
      >
        <div
          className="h-full rounded-full bg-tide"
          style={{ width: `${f * 100}%` }}
        />
      </div>
    </div>
  )
}

const hunterSteps = [
  'commit hunter note',
  'announce wasm hash',
  'claimer deploys exploit',
  'claim_anon',
]
const names: Record<string, string> = {
  'commit hunter note': 'Commit',
  'announce wasm hash': 'Announce',
  'claimer deploys exploit': 'Deploy exploit',
  claim_anon: 'Claim',
}

export default function Costs({ view }: { view: ZkView }) {
  const l = view.limits
  const steps = hunterSteps
    .map((label) => recorded.costs.find((c) => c.label === label))
    .filter((c) => c !== undefined)
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <h3 className="mb-2 text-2xl tracking-[-0.02em]">
          The claim transaction
        </h3>
        <Meter
          label="CPU instructions"
          value={l.claimInstructions}
          limit={l.instructionLimit}
          text={`${l.claimInstructions === null ? '' : formatMillions(l.claimInstructions)} of ${formatMillions(l.instructionLimit)}`}
        />
        <Meter
          label="Transaction envelope"
          value={l.envelopeBytes}
          limit={TX_SIZE_LIMIT}
          text={`${l.envelopeBytes === null ? '' : n(l.envelopeBytes)} B of ${n(TX_SIZE_LIMIT)} B`}
        />
        <dl className="mt-2">
          <Kv label="Fee charged">
            {l.feeChargedStroops === null
              ? 'Not measured yet'
              : xlm(l.feeChargedStroops)}
          </Kv>
          <Kv label="Proof size">{n(recorded.zk.proofBytes)} B</Kv>
          <Kv label="Time to prove">
            {(recorded.zk.proveMs / 1000).toFixed(1)} s on a laptop
          </Kv>
        </dl>
      </Card>
      <div className={cnm(tableShell, 'self-start')}>
        <table className="w-full text-left text-base">
          <caption className="sr-only">
            Cost of each hunter step in the recorded run
          </caption>
          <thead>
            <tr>
              <th scope="col" className={th}>
                Recorded step
              </th>
              <th scope="col" className={cnm(th, 'text-right')}>
                Instructions
              </th>
              <th scope="col" className={cnm(th, 'text-right')}>
                Fee
              </th>
            </tr>
          </thead>
          <tbody>
            {steps.map((c) => (
              <tr key={c.label} className={row}>
                <td className={cnm(td, 'text-abyss')}>
                  {names[c.label] ?? c.label}
                </td>
                <td className={cnm(td, 'text-right font-mono text-sm')}>
                  {formatMillions(c.instructions)}
                </td>
                <td className={cnm(td, 'text-right font-mono text-sm')}>
                  {xlm(c.feeChargedStroops)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
