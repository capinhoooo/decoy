import { useEffect, useRef, useState } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import AirCard from '@/components/cards/AirCard'
import LabelPill from '@/components/ui/LabelPill'

gsap.registerPlugin(ScrollTrigger)

export interface RowCard {
  title: string
  fact: React.ReactNode
  scene: React.ReactNode
  tone?: 'light' | 'dark'
}

const PEEK = 24
const VISIBLE = 3

const arrow =
  'inline-flex size-10 items-center justify-center rounded-full text-abyss transition-[background-color,opacity] duration-[400ms] ease-spring enabled:hover:bg-sky disabled:opacity-35'

