import { createFileRoute } from '@tanstack/react-router'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import DecoyMark from '@/components/DecoyMark'
import AirCard from '@/components/cards/AirCard'
import { LpPoolScene } from '@/components/cards/pages'
import { Card, PageShell, SectionTitle } from '@/components/ui/Card'
import { QueryError, Skeleton, SourceChip } from '@/components/ui/Status'
import { useFleet, useProofs } from '@/hooks/queries'

export const Route = createFileRoute('/lp')({
  head: () => ({ meta: [{ title: 'LPs | Decoy' }] }),
  component: LpPage,
})

