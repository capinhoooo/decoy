import { createFileRoute } from '@tanstack/react-router'
import AirCard from '@/components/cards/AirCard'
import {
  ProofClaimScene,
  ProofDrillsScene,
  ProofStampScene,
} from '@/components/cards/pages'
import { shorten } from '@/lib/explorer'
import { AddressLink, Hash, TxLink } from '@/components/ui/AddressLink'
import { Card, PageShell, Pill, SectionTitle } from '@/components/ui/Card'
import {
  ExploreHeader,
  IconDisc,
  Section,
  row,
  tableShell,
  td,
  th,
} from '@/components/ui/Explore'
import { Cmd, Kv } from '@/components/ui/Code'
import { cnm } from '@/utils/style'
import { useProofs } from '@/hooks/queries'

export const Route = createFileRoute('/proofs')({
  head: () => ({ meta: [{ title: 'Proofs | Decoy' }] }),
  component: ProofsPage,
})

