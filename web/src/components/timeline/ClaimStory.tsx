import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import { CheckGlyph } from '@/components/cards/stickers'
import { formatUnits } from '@/lib/amount'
import { shorten } from '@/lib/explorer'

gsap.registerPlugin(ScrollTrigger)

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const BAR_MAX = 176

interface StoryProps {
  txHash: string
  ledger: number | undefined
  hunter: string
  bounty: string
  before: Array<string>
  after: Array<string>
  versions: Array<number>
}

