import { useIsFetching } from '@tanstack/react-query'
import type { ZkData, ZkFallback } from '@/lib/zk'
import { Pill } from '@/components/ui/Card'
import { StatusDot } from '@/components/ui/Status'

const why: Record<ZkFallback, string> = {
  offline: 'The API did not answer.',
  'not-deployed': 'The API has no ZK fleet deployed.',
  invalid: 'The API sent a reply this page could not read.',
}

/** Says where the numbers on the page come from. */
export default function SourceChip({ data }: { data: ZkData }) {
  const checking = useIsFetching({ queryKey: ['zk'] }) > 0
  if (data.source === 'live')
    return (
      <Pill tone="sky" role="status">
        <StatusDot state="armed" className="text-tide" />
        Live from the API
      </Pill>
    )
  if (!data.reason && checking)
    return (
      <Pill tone="outline" role="status">
        Checking the API
      </Pill>
    )
  return (
    <Pill tone="abyss" role="status">
      From recorded proof
    </Pill>
  )
}

export function sourceNote(data: ZkData): string | null {
  if (data.source === 'live') return null
  return data.reason
    ? `${why[data.reason]} Showing the run recorded in proofs/zk.json.`
    : null
}
