import { useLayoutEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { gsap } from 'gsap'
import { StatusDot } from '@/components/ui/Status'
import { buttonClass } from '@/components/ui/Button'
import { useStatus } from '@/hooks/queries'
import HeroReel from '@/components/home/HeroReel'

