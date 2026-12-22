import {
  BadgeCheck,
  Check,
  Hash,
  Layers,
  LoaderCircle,
  ShieldCheck,
  Terminal,
  Timer,
  Zap,
} from 'lucide-react'
import type { RowCard } from '@/components/home/CardRow'
import { Ticket } from '@/components/cards/stickers'
import {
  Disc,
  Obj,
  Scene,
  Sparks,
  Tag,
  count,
  inOut,
  pop,
  seq,
  sine,
  useScene,
} from '@/components/cards/kit'
import { useProofs, useStatus } from '@/hooks/queries'
import { formatUnits } from '@/lib/amount'
import { shorten } from '@/lib/explorer'

const n = (v: number) => v.toLocaleString('en-US')
const k = (key: string) => `[data-k="${key}"]`

/** A touch indicator: a ring that presses where the story taps. */
function Tap({ id, className }: { id: string; className: string }) {
  return (
    <span
      data-k={id}
      className={`absolute size-11 rounded-full border-[3px] border-white bg-white/40 opacity-0 shadow-[0_4px_14px_rgba(5,20,32,0.3)] ${className}`}
    />
  )
}

function tap(tl: gsap.core.Timeline, key: string, at: number) {
  tl.fromTo(
    k(key),
    { opacity: 0, scale: 1.4 },
    { opacity: 1, scale: 1, duration: 0.25, ease: 'power2.out' },
    at,
  )
    .to(k(key), { scale: 0.8, duration: 0.12, ease: 'power2.in' }, at + 0.3)
    .to(k(key), { opacity: 0, scale: 1.2, duration: 0.3 }, at + 0.45)
}

/* Row 1: the claim flow. */

function CommitScene({ ledger }: { ledger: number }) {
  const ref = useScene(
    (tl) => {
      inOut(tl, k('busy'), 0.2, 1.1, { y: -18, scale: 0.9 })
      tl.to(k('spin'), { rotation: 360 * 2, duration: 1.4, ease: 'none' }, 0.2)
      inOut(tl, k('done'), 1.75, 1.6, { y: -18, scale: 0.9 })
      pop(tl, k('num'), 1.8, 1.06)
      seq(
        tl,
        k('caret'),
        [
          [0.5, { opacity: 0 }],
          [0.5, { opacity: 1 }],
          [0.5, { opacity: 0 }],
          [0.5, { opacity: 1 }],
        ],
        0,
        'steps(1)',
      )
    },
    4.4,
    2.6,
  )
  return (
    <Scene sceneRef={ref} className="bg-sky">
      <div className="absolute top-[33%] right-[8%] -bottom-[8%] left-[8%] rounded-[36px] bg-abyss px-6 pt-[92px] text-mist shadow-[0_18px_40px_rgba(11,42,61,0.35)]">
        <p className="font-mono text-sm text-mist/60">commit(hunter, hash)</p>
        <p className="mt-6 text-sm text-mist/60">Ledger</p>
        <p
          data-k="num"
          className="origin-left text-[56px] leading-[1.05] font-semibold tracking-tight"
        >
          {n(ledger)}
          <span
            data-k="caret"
            className="ml-1 inline-block h-11 w-[3px] translate-y-1 bg-lagoon"
          />
        </p>
        <p className="mt-4 flex items-center gap-2 text-sm text-mist/70">
          <Hash className="size-4" /> first hunter owns the exploit
        </p>
      </div>
      <Tag
        dark
        data-k="busy"
        className="top-[35.5%] left-[15%] opacity-0 bg-deep"
        icon={<LoaderCircle data-k="spin" className="size-4" />}
      >
        Committing
      </Tag>
      <Tag
        data-k="done"
        className="top-[35.5%] left-[15%] opacity-0"
        icon={<Check className="size-4" />}
      >
        Committed
      </Tag>
      <Sparks
        at={[
          [78, 34, 20, 1.9],
          [70, 44, 12, 2.1],
        ]}
      />
    </Scene>
  )
}

function DeployScene({ ledger }: { ledger: number }) {
  const ref = useScene(
    (tl) => {
      tl.to(
        k('obj'),
        {
          y: 18,
          scaleY: 0.95,
          scaleX: 1.03,
          duration: 0.5,
          ease: 'power2.inOut',
        },
        0.2,
      )
        .to(
          k('obj'),
          {
            y: -70,
            scaleY: 1.04,
            scaleX: 0.98,
            duration: 0.7,
            ease: 'power3.out',
          },
          0.7,
        )
        .to(k('obj'), { scaleY: 1, scaleX: 1, duration: 0.4, ease: sine }, 1.4)
        .to(k('obj'), { y: 0, duration: 2, ease: sine }, 2.1)
      seq(
        tl,
        '[data-disc]',
        [
          [0.8, { yPercent: -24, scale: 1.1 }],
          [2.6, { yPercent: 0, scale: 1 }],
        ],
        0.7,
      )
      inOut(tl, k('tag'), 1.2, 2)
    },
    4.4,
    1.9,
  )
  return (
    <Scene sceneRef={ref} className="field-tide">
      <Disc className="-bottom-[48%] -left-[12%] w-[124%] opacity-80" />
      <span
        data-k="obj"
        className="absolute top-[34%] left-[32%] block w-[38%]"
      >
        <Obj name="rocket" />
      </span>
      <Tag
        data-k="tag"
        className="bottom-[10%] left-[8%] opacity-0"
        icon={<BadgeCheck className="size-4" />}
      >
        Deployed at {n(ledger)}
      </Tag>
      <Sparks
        at={[
          [30, 86, 18, 1.0],
          [66, 90, 14, 1.1],
          [74, 36, 22, 1.7],
          [18, 44, 14, 2.0],
        ]}
      />
    </Scene>
  )
}

const RAIN: Array<[number, number, number]> = [
  [6, 40, -14],
  [30, 34, 10],
  [62, 38, -8],
  [80, 46, 16],
  [12, 70, 12],
  [70, 72, -12],
  [40, 86, 6],
  [84, 88, -18],
]

function ClaimScene({ bounty }: { bounty: string }) {
  const ref = useScene(
    (tl, q) => {
      tap(tl, 'tap', 0.3)
      tl.to(k('btn'), { scale: 0.94, duration: 0.12, ease: 'power2.in' }, 0.6)
        .to(
          k('btn'),
          { scale: 1.1, opacity: 0, duration: 0.3, ease: 'power2.out' },
          0.72,
        )
        .fromTo(
          k('big'),
          { opacity: 0, scale: 0.7 },
          { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(2)' },
          0.85,
        )
      count(
        tl,
        q(k('amt')),
        0,
        Number(bounty.replace(/,/g, '')) || 0,
        0.85,
        0.9,
      )
      q(k('t')).forEach((el, i) => {
        tl.fromTo(
          el,
          { y: -420, rotation: 0, opacity: 1 },
          { y: 0, rotation: RAIN[i][2], duration: 0.9, ease: 'bounce.out' },
          0.9 + i * 0.08,
        )
      })
      tl.to(
        [k('big'), ...q(k('t'))],
        { opacity: 0, duration: 0.35 },
        4.1,
      ).fromTo(
        k('btn'),
        { opacity: 0, scale: 0.9 },
        { opacity: 1, scale: 1, duration: 0.4, ease: 'back.out(2)' },
        4.45,
      )
    },
    5,
    2.6,
  )
  return (
    <Scene sceneRef={ref} className="bg-abyss">
      {RAIN.map(([x, y], i) => (
        <Ticket
          key={i}
          data-k="t"
          label="paid"
          tone={i % 3 ? 'paid' : 'frozen'}
          className="opacity-0"
          style={{ left: `${x}%`, top: `${y}%` }}
        />
      ))}
      <div
        data-k="btn"
        className="absolute top-[52%] left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full bg-mist py-4 pr-8 pl-4 text-2xl font-semibold whitespace-nowrap text-abyss"
      >
        <span className="flex size-11 items-center justify-center rounded-full bg-lagoon">
          <Zap className="size-6" />
        </span>
        Claim bounty
      </div>
      <Tap id="tap" className="top-[56%] left-[62%]" />
      <div
        data-k="big"
        className="absolute inset-x-0 top-[46%] text-center text-mist opacity-0"
      >
        <p className="text-[84px] leading-none font-semibold tracking-tight">
          +<span data-k="amt">{bounty}</span>
        </p>
        <p className="mt-3 text-lg">XLM bounty paid</p>
      </div>
    </Scene>
  )
}

function FreezeScene({ versions }: { versions: Array<number> }) {
  const ref = useScene(
    (tl) => {
      seq(
        tl,
        k('obj'),
        [
          [0.06, { x: -5 }],
          [0.06, { x: 5 }],
          [0.06, { x: -4 }],
          [0.06, { x: 3 }],
          [0.1, { x: 0 }],
        ],
        0.3,
        'none',
      )
      tl.fromTo(
        k('frost'),
        { opacity: 0, scale: 0.6 },
        { opacity: 1, scale: 1.25, duration: 0.7, ease: 'power2.out' },
        0.6,
      ).to(k('frost'), { opacity: 0, duration: 1.2, ease: sine }, 1.4)
      pop(tl, k('obj'), 0.6, 1.06)
      versions.slice(0, 3).forEach((_, i) =>
        inOut(tl, k(`p${i}`), 1 + i * 0.25, 2.6 - i * 0.25, {
          x: -16,
          scale: 0.94,
        }),
      )
      seq(
        tl,
        k('obj'),
        [
          [2.4, { y: -8 }],
          [2.2, { y: 0 }],
        ],
        0.6,
      )
    },
    5.2,
    2.2,
  )
  return (
    <Scene sceneRef={ref} className="fld-mist">
      <span
        data-k="frost"
        className="absolute top-[30%] left-[22%] aspect-square w-[70%] rounded-full bg-[radial-gradient(closest-side,#ffffff,rgba(169,228,247,0.6)_55%,transparent)] opacity-0"
      />
      <span
        data-k="obj"
        className="absolute top-[30%] left-[40%] block w-[48%]"
      >
        <Obj name="icelock" />
      </span>
      {versions.slice(0, 3).map((v, i) => (
        <Tag
          key={i}
          dark
          data-k={`p${i}`}
          className="left-[7%] opacity-0"
          style={{ top: `${62 + i * 11}%` }}
          icon={<Layers className="size-4" />}
        >
          Pool {i} frozen, v{v}
        </Tag>
      ))}
      <Sparks
        at={[
          [30, 34, 16, 0.7],
          [86, 40, 22, 0.8],
          [26, 56, 12, 0.9],
        ]}
        className="text-tide"
      />
    </Scene>
  )
}

function ExitScene() {
  const ref = useScene(
    (tl) => {
      tap(tl, 'tap1', 0.3)
      seq(
        tl,
        k('swap'),
        [
          [0.06, { x: -8 }],
          [0.06, { x: 8 }],
          [0.06, { x: -6 }],
          [0.06, { x: 4 }],
          [0.1, { x: 0 }],
        ],
        0.65,
        'none',
      )
      inOut(tl, k('no'), 0.7, 1, { y: -14, scale: 0.9 })
      tap(tl, 'tap2', 2.2)
      pop(tl, k('wd'), 2.5, 0.95)
      inOut(tl, k('ok'), 2.6, 1.3, { y: -14, scale: 0.9 })
      seq(tl, k('buoy'), [
        [2.4, { y: -10, rotation: 8 }],
        [2.4, { y: 0, rotation: 0 }],
      ])
    },
    4.8,
    3.0,
  )
  return (
    <Scene sceneRef={ref} className="bg-lagoon">
      <span
        data-k="buoy"
        className="absolute top-[20%] right-[6%] block w-[30%]"
      >
        <Obj name="lifebuoy" lazy />
      </span>
      <div className="absolute top-[46%] right-[8%] -bottom-[8%] left-[8%] rounded-[36px] bg-white p-5 shadow-[0_18px_40px_rgba(11,42,61,0.3)]">
        <p className="text-sm font-semibold text-tide">Your position</p>
        <div
          data-k="swap"
          className="mt-4 rounded-2xl bg-mist px-5 py-4 text-lg font-semibold text-abyss/40 line-through"
        >
          Swap
        </div>
        <div
          data-k="wd"
          className="mt-3 rounded-2xl bg-abyss px-5 py-4 text-lg font-semibold text-mist"
        >
          Withdraw
        </div>
      </div>
      <Tap id="tap1" className="top-[59%] left-[60%]" />
      <Tap id="tap2" className="top-[73%] left-[60%]" />
      <Tag dark data-k="no" className="top-[37%] left-[8%] opacity-0">
        Refused, #1000
      </Tag>
      <Tag
        data-k="ok"
        className="top-[37%] left-[8%] opacity-0"
        icon={<Check className="size-4" />}
      >
        Withdrawn
      </Tag>
    </Scene>
  )
}

/* Row 2: the hunter kit. */

const STEPS = ['commit', 'deploy', 'simulate', 'claim']

