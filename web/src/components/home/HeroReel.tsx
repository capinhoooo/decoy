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

/** A 16 s motion reel behind the hero copy, scene by scene like a product film. */
export default function HeroReel() {
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = root.current
    if (!el) return
    const mm = gsap.matchMedia()
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const ctx = gsap.context(() => {
        const q = (s: string) =>
          gsap.utils.toArray<Element>(el.querySelectorAll(s))
        const tl = gsap.timeline({ repeat: -1 })

        // 0 to 4.2 s: flat ribbons draw in and sway.
        tl.set('[data-s="ribbons"]', { autoAlpha: 1, scale: 1 }, 0)
        q('[data-rib]').forEach((p, i) => {
          const [, , from, to] = RIBBONS[i]
          tl.fromTo(
            p,
            { strokeDashoffset: 2600, attr: { d: from } },
            { strokeDashoffset: 0, duration: 1.6, ease: 'power3.out' },
            i * 0.12,
          ).to(
            p,
            { attr: { d: to }, duration: 3.6, ease: 'sine.inOut' },
            0.4 + i * 0.08,
          )
        })
        // 4.0 s: a disc grows from the centre and swallows the frame.
        tl.fromTo(
          '[data-k="disc"]',
          { scale: 0, autoAlpha: 1 },
          { scale: 1, duration: 0.8, ease: 'power3.in' },
          3.6,
        )
          .set('[data-s="ribbons"]', { autoAlpha: 0 }, 4.4)
          .set('[data-s="bars"]', { autoAlpha: 1 }, 4.4)
          .to(
            '[data-k="disc"]',
            { scale: 2.4, autoAlpha: 0, duration: 0.6, ease: 'power2.out' },
            4.4,
          )

        // 4.4 to 8 s: the pool fleet bobs, then freezes in a wave from the decoy.
        q('[data-bar]').forEach((b, i) => {
          tl.fromTo(
            b,
            { y: 60, opacity: 0 },
            { y: 0, opacity: 1, duration: 0.5, ease: 'back.out(1.6)' },
            4.4 + i * 0.04,
          )
            .to(
              b,
              { y: i % 2 ? -18 : 14, duration: 1.2, ease: 'sine.inOut' },
              5,
            )
            .to(
              b.querySelector('rect'),
              { attr: { fill: '#e6f8ff' }, duration: 0.25 },
              6.4 + Math.abs(i - 4) * 0.06,
            )
        })
        tl.fromTo(
          '[data-k="trip"]',
          { scaleX: 0, autoAlpha: 1 },
          { scaleX: 1, duration: 0.5, ease: 'power2.out' },
          6.3,
        ).to(
          '[data-s="bars"]',
          { scale: 1.6, autoAlpha: 0, duration: 0.6, ease: 'power2.in' },
          7.6,
        )

        // 8 to 11 s: bounty tickets spiral out around a big ticket.
        tl.set('[data-s="tickets"]', { autoAlpha: 1 }, 8)
          .fromTo(
            '[data-k="big"]',
            { scale: 0.2, rotation: -30 },
            { scale: 1, rotation: -6, duration: 0.7, ease: 'back.out(1.8)' },
            8,
          )
          .to(
            '[data-k="big"]',
            { rotation: 4, scale: 1.08, duration: 2.2, ease: 'sine.inOut' },
            8.7,
          )
        q('[data-t]').forEach((t, i) => {
          const d = TICKETS[i]
          tl.fromTo(
            t,
            { x: 0, y: 0, rotation: 0, scale: 0.3, opacity: 0 },
            {
              x: d.x,
              y: d.y,
              rotation: d.rot,
              scale: 1,
              opacity: 1,
              duration: 1.2,
              ease: 'power3.out',
            },
            8.1 + i * 0.02,
          ).to(
            t,
            {
              x: d.x * 1.7,
              y: d.y * 1.7,
              rotation: d.rot + 40,
              duration: 1.8,
              ease: 'power1.in',
            },
            9.3,
          )
        })

        // 11 s: a blurred band wipes into the airbrush collage.
        tl.fromTo(
          '[data-k="band"]',
          { yPercent: 160, autoAlpha: 1 },
          { yPercent: -160, duration: 0.9, ease: 'power2.inOut' },
          10.7,
        )
          .set('[data-s="tickets"]', { autoAlpha: 0 }, 11.1)
          .set('[data-s="air"]', { autoAlpha: 1 }, 11.1)
          .fromTo(
            '[data-s="air"]',
            { scale: 1.15 },
            { scale: 1, duration: 4.4, ease: 'power1.out' },
            11.1,
          )
        q('[data-float]').forEach((f, i) => {
          tl.fromTo(
            f,
            { y: 40, opacity: 0 },
            { y: 0, opacity: 1, duration: 0.7, ease: 'back.out(1.6)' },
            11.2 + i * 0.12,
          ).to(
            f,
            {
              y: i % 2 ? -14 : 12,
              rotation: i % 2 ? 4 : -3,
              duration: 3,
              ease: 'sine.inOut',
            },
            12,
          )
        })
        q('[data-spk]').forEach((s, i) => {
          const at = 12 + i * 0.5
          tl.fromTo(
            s,
            { scale: 0, rotation: 0 },
            { scale: 1, rotation: 45, duration: 0.25, ease: 'back.out(2)' },
            at,
          ).to(
            s,
            { scale: 0, rotation: 90, duration: 0.25, ease: 'power2.in' },
            at + 0.25,
          )
        })
        // 15.4 s: fade back to the ribbons.
        tl.to(
          '[data-s="air"]',
          { autoAlpha: 0, duration: 0.6, ease: 'power2.in' },
          15.4,
        ).set(q('[data-rib]'), { strokeDashoffset: 2600 }, D)
      }, el)
      return () => ctx.revert()
    })
    return () => mm.revert()
  }, [])

  const svg = 'absolute inset-0 size-full'
  return (
    <div
      ref={root}
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden bg-abyss"
    >
      <svg
        data-s="ribbons"
        viewBox="0 0 1600 900"
        preserveAspectRatio="xMidYMid slice"
        className={svg}
      >
        {RIBBONS.map(([c, w, from], i) => (
          <path
            key={i}
            data-rib
            d={from}
            fill="none"
            stroke={c}
            strokeWidth={w}
            strokeLinecap="round"
            strokeDasharray="2600"
          />
        ))}
      </svg>

      <svg
        data-s="bars"
        viewBox="0 0 1600 900"
        preserveAspectRatio="xMidYMid slice"
        className={`${svg} invisible`}
      >
        {BARS.map(([x, y, w, h, wt, wb], i) => (
          <g key={i} data-bar>
            <line
              x1={x + w / 2}
              x2={x + w / 2}
              y1={y - wt}
              y2={y + h + wb}
              stroke="#4db6d6"
              strokeWidth="6"
            />
            <rect
              x={x}
              y={y}
              width={w}
              height={h}
              rx="10"
              fill={i === 4 ? '#a9e4f7' : i % 2 ? '#1e7ea0' : '#4db6d6'}
            />
          </g>
        ))}
        <rect
          data-k="trip"
          x="0"
          y="446"
          width="1600"
          height="8"
          fill="#e6f8ff"
          className="invisible origin-center"
        />
      </svg>

      <div
        data-s="tickets"
        className="invisible absolute inset-0 flex items-center justify-center"
      >
        {TICKETS.map((t, i) => (
          <span key={i} data-t className="absolute scale-[1.6]">
            <Ticket
              label={t.label}
              tone={t.label === 'paid' ? 'paid' : 'frozen'}
              className="relative"
            />
          </span>
        ))}
        <div
          data-k="big"
          className="relative rounded-[28px] bg-lagoon px-14 py-8 text-center text-abyss shadow-[0_30px_60px_rgba(5,20,32,0.45)]"
        >
          <p className="text-[88px] leading-none font-semibold tracking-tight">
            +100
          </p>
          <p className="mt-2 text-2xl">XLM bounty</p>
        </div>
      </div>

      <div data-s="air" className="field-tide invisible absolute inset-0">
        <span className="air-disc absolute top-[20%] left-[20%] aspect-square w-[60%] opacity-80 blur-[50px]" />
        <span data-float className="absolute top-[8%] left-[6%] block w-[16%]">
          <Obj name="icelock" />
        </span>
        <span
          data-float
          className="absolute top-[58%] left-[10%] block w-[20%]"
        >
          <Obj name="seal" />
        </span>
        <span data-float className="absolute top-[6%] right-[8%] block w-[22%]">
          <Obj name="switch" />
        </span>
        <span
          data-float
          className="absolute right-[6%] bottom-[4%] block w-[16%]"
        >
          <Obj name="lighthouse" />
        </span>
        <span
          data-float
          className="absolute top-[47%] left-[3%] rounded-full bg-white px-6 py-3 text-xl font-semibold text-abyss shadow-[0_10px_24px_rgba(5,20,32,0.3)]"
        >
          Fleet frozen
        </span>
        <span
          data-float
          className="absolute top-[45%] right-[3%] rounded-full bg-abyss px-6 py-3 text-xl font-semibold text-mist shadow-[0_10px_24px_rgba(5,20,32,0.3)]"
        >
          +100 XLM paid
        </span>
        {[
          [30, 30],
          [70, 66],
          [62, 20],
          [22, 80],
        ].map(([x, y]) => (
          <span
            key={`${x}-${y}`}
            data-spk
            className="absolute size-7 scale-0 text-white"
            style={{ left: `${x}%`, top: `${y}%` }}
          >
            <Star4 className="size-full" />
          </span>
        ))}
      </div>

      <span
        data-k="disc"
        className="invisible absolute top-1/2 left-1/2 aspect-square w-[160%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-deep"
      />
      <span
        data-k="band"
        className="invisible absolute inset-x-0 top-1/3 h-1/3 bg-sky/70 blur-3xl"
      />
      {/* Keeps the copy readable over every scene. */}
      <span className="absolute inset-0 bg-[radial-gradient(60%_55%_at_50%_50%,rgba(11,42,61,0.5),rgba(11,42,61,0))]" />
    </div>
  )
}
