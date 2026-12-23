import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import { Star4, Ticket } from '@/components/cards/stickers'
import { Obj } from '@/components/cards/kit'

/** Flat ribbons: [color, width, from path, to path]. Same command structure so GSAP can tween `d`. */
const RIBBONS: Array<[string, number, string, string]> = [
  [
    '#1e7ea0',
    120,
    'M -200 760 C 300 420 700 980 1800 260',
    'M -200 640 C 420 980 900 240 1800 520',
  ],
  [
    '#a9e4f7',
    90,
    'M -200 180 C 500 520 900 -80 1800 420',
    'M -200 360 C 380 -60 1100 620 1800 140',
  ],
  [
    '#4db6d6',
    104,
    'M 200 1100 C 520 500 1000 700 1500 -200',
    'M -100 1000 C 700 640 760 220 1700 -100',
  ],
  [
    '#e6f8ff',
    46,
    'M -200 520 C 400 300 1100 900 1800 640',
    'M -200 420 C 600 820 1000 160 1800 760',
  ],
  [
    '#104e6f',
    140,
    'M 1700 1100 C 1100 600 700 820 -200 120',
    'M 1800 900 C 1200 300 500 1000 -200 300',
  ],
  [
    '#5fa9c4',
    70,
    'M 600 -200 C 760 300 300 600 900 1100',
    'M 1000 -200 C 700 360 1200 700 500 1100',
  ],
  [
    '#2b93b8',
    88,
    'M -200 880 C 500 700 1000 1000 1800 820',
    'M -200 780 C 600 1000 1100 640 1800 900',
  ],
  [
    '#c7eefa',
    60,
    'M 1300 -200 C 1100 300 1500 600 1200 1100',
    'M 1500 -200 C 1300 400 1000 700 1400 1100',
  ],
  [
    '#0f5f80',
    110,
    'M -200 60 C 600 260 900 -40 1800 180',
    'M -200 200 C 500 -40 1100 300 1800 40',
  ],
]

/** Pool bars: [x, y, w, h, wickTop, wickBottom]. */
const BARS: Array<[number, number, number, number, number, number]> = [
  [80, 160, 150, 190, 60, 90],
  [300, 420, 120, 150, 80, 70],
  [470, 90, 170, 210, 50, 120],
  [700, 520, 140, 170, 90, 60],
  [900, 240, 180, 230, 70, 90],
  [1130, 600, 120, 160, 60, 80],
  [1300, 140, 160, 200, 80, 70],
  [1480, 470, 140, 180, 70, 90],
  [200, 700, 130, 140, 60, 50],
  [1020, 760, 150, 130, 50, 60],
]

const TICKETS = Array.from({ length: 22 }, (_, i) => {
  const a = (i / 22) * Math.PI * 2
  const r = 300 + (i % 4) * 90
  return {
    x: Math.cos(a) * r,
    y: Math.sin(a) * r * 0.62,
    rot: (a * 180) / Math.PI + 90,
    label: i % 3 ? 'paid' : 'frozen',
  }
})

const D = 16

