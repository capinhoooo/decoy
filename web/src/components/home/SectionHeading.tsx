import { useEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import type { LinkProps } from '@tanstack/react-router'
import DecoyMark from '@/components/DecoyMark'
import { cnm } from '@/utils/style'

gsap.registerPlugin(ScrollTrigger)

interface SectionHeadingProps {
  id: string
  before: string
  after: string
  pill: { label: string; to: LinkProps['to'] }
  /** Pinned heading sits behind the card row and releases after 330px. */
  className?: string
}

