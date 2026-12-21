import { createFileRoute } from '@tanstack/react-router'
import type { PoolView, StatusView } from '@/lib/types'
import AirCard from '@/components/cards/AirCard'
import { FleetPoolScene } from '@/components/cards/pages'
import KeeperPanel from '@/components/actions/KeeperPanel'
import { Card, PageShell, Pill } from '@/components/ui/Card'
import {
  ExploreHeader,
  IconDisc,
  Section,
  row,
  tableShell,
  td,
  th,
} from '@/components/ui/Explore'
import { cnm } from '@/utils/style'
import { AddressLink, Hash } from '@/components/ui/AddressLink'
import { Kv } from '@/components/ui/Code'
import {
  QueryError,
  Skeleton,
  SourceChip,
  StatusBadge,
} from '@/components/ui/Status'
import { useFleet, useStatus } from '@/hooks/queries'
import { useNow } from '@/hooks/useNow'
import { formatUnits, ratioAtLeast, ratioDecimal } from '@/lib/amount'

export const Route = createFileRoute('/fleet')({
  head: () => ({ meta: [{ title: 'Fleet | Decoy' }] }),
  component: FleetPage,
})

const versionLabel = (v: number | null) =>
  v === null
    ? 'unknown'
    : v === 1
      ? '1 (live)'
      : v === 2
        ? '2 (patched)'
        : v === 99
          ? '99 (frozen)'
          : String(v)

function Countdown({ eta }: { eta: number }) {
  const now = useNow()
  if (now === null) return <span>...</span>
  const s = Math.floor(eta - now / 1000)
  if (s <= 0) return <span>ready to apply</span>
  return (
    <span>{`${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`}</span>
  )
}

