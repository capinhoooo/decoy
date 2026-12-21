import { Link } from '@tanstack/react-router'
import DecoyMark from '@/components/DecoyMark'
import { LinkButton } from '@/components/ui/Button'
import { Wordmark } from '@/components/SiteHeader'
import { config } from '@/config'
import { addressUrl } from '@/lib/explorer'
import { staticProofs } from '@/lib/proofs'

interface Col {
  title: string
  items: Array<{ label: string; to?: string; href?: string }>
}

