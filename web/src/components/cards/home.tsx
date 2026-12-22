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

function PluginScene({ bounty, live }: { bounty: string; live: string }) {
  const ref = useScene(
    (tl, q) => {
      tl.fromTo(
        k('cmd'),
        { clipPath: 'inset(0 100% 0 0)' },
        { clipPath: 'inset(0 0% 0 0)', duration: 0.8, ease: 'steps(18)' },
        0.2,
      )
      q(k('ln')).forEach((el, i) => {
        tl.fromTo(
          el,
          { opacity: 0, x: -10 },
          { opacity: 1, x: 0, duration: 0.3, ease: 'power2.out' },
          1.2 + i * 0.4,
        )
      })
      inOut(tl, k('tag'), 3, 1.4)
      tl.to([k('cmd'), ...q(k('ln'))], { opacity: 0, duration: 0.3 }, 4.9).set(
        k('cmd'),
        { opacity: 1, clipPath: 'inset(0 100% 0 0)' },
        5.25,
      )
    },
    5.4,
    3.6,
  )
  return (
    <Scene sceneRef={ref} className="bg-deep">
      <div className="absolute top-[30%] right-[7%] bottom-[16%] left-[7%] rounded-[28px] bg-abyss p-6 font-mono text-[15px] leading-7 text-mist shadow-[0_18px_40px_rgba(5,20,32,0.4)]">
        <div className="mb-4 flex gap-2">
          <span className="size-3 rounded-full bg-tide" />
          <span className="size-3 rounded-full bg-lagoon" />
          <span className="size-3 rounded-full bg-sky" />
        </div>
        <p data-k="cmd" className="whitespace-nowrap text-sky">
          $ stellar decoy hunt
        </p>
        {STEPS.map((s) => (
          <p key={s} data-k="ln" className="flex items-center gap-2 opacity-0">
            <Check className="size-4 text-lagoon" /> {s}
            {s === 'claim' && <span className="text-sky">+{bounty} XLM</span>}
          </p>
        ))}
      </div>
      <Tag
        data-k="tag"
        className="bottom-[6%] left-[10%] opacity-0"
        icon={<ShieldCheck className="size-4" />}
      >
        Fleet {live}
      </Tag>
    </Scene>
  )
}

function SkillScene() {
  const ref = useScene(
    (tl, q) => {
      inOut(tl, k('you'), 0.2, 3.8, { y: 14, scale: 0.9 })
      inOut(tl, k('dots'), 0.9, 0.8, { y: 14, scale: 0.9 })
      q(k('d')).forEach((el, i) => {
        tl.to(
          el,
          { y: -5, duration: 0.2, yoyo: true, repeat: 3, ease: sine },
          0.95 + i * 0.12,
        )
      })
      inOut(tl, k('agent'), 2.1, 1.9, { y: 14, scale: 0.9 })
      tl.fromTo(
        k('plane'),
        { x: -260, y: 160, rotation: -8, opacity: 1 },
        { x: 0, y: 0, rotation: 0, duration: 1.3, ease: 'power3.out' },
        2.1,
      ).to(
        k('plane'),
        { x: 260, y: -180, opacity: 0, duration: 0.8, ease: 'power2.in' },
        4.3,
      )
    },
    5.2,
    3.4,
  )
  const bubble =
    'absolute max-w-[78%] rounded-[24px] px-5 py-3.5 text-lg leading-6 font-semibold shadow-[0_8px_20px_rgba(11,42,61,0.18)] opacity-0'
  return (
    <Scene sceneRef={ref} className="fld-sky">
      <p
        data-k="you"
        className={`${bubble} top-[36%] right-[7%] rounded-br-md bg-abyss text-mist`}
      >
        Hunt the decoy
      </p>
      <p
        data-k="dots"
        className={`${bubble} top-[52%] left-[7%] flex gap-1.5 rounded-bl-md bg-white`}
      >
        {[0, 1, 2].map((i) => (
          <span key={i} data-k="d" className="size-2.5 rounded-full bg-tide" />
        ))}
      </p>
      <p
        data-k="agent"
        className={`${bubble} top-[52%] left-[7%] rounded-bl-md bg-white text-abyss`}
      >
        Committed, deployed, claimed.
      </p>
      <span
        data-k="plane"
        className="absolute top-[68%] left-[54%] block w-[34%] opacity-0"
      >
        <Obj name="plane" lazy />
      </span>
    </Scene>
  )
}

function KeyScene() {
  const ref = useScene(
    (tl) => {
      tl.to(
        k('obj'),
        { x: -18, y: 10, duration: 0.6, ease: 'power2.inOut' },
        0.2,
      )
        .to(
          k('obj'),
          { rotation: -38, duration: 0.5, ease: 'back.out(2.5)' },
          0.85,
        )
        .to(k('obj'), { rotation: 0, x: 0, y: 0, duration: 1.2, ease: sine }, 3)
      inOut(tl, k('ok'), 1.3, 1.8, { x: 14, scale: 0.94 })
      seq(tl, '[data-disc]', [
        [2.2, { xPercent: 20, scale: 1.08 }],
        [2.2, { xPercent: 0, scale: 1 }],
      ])
    },
    4.4,
    2.0,
  )
  return (
    <Scene sceneRef={ref} className="field-deep">
      <Disc className="top-[30%] -left-[34%] w-[120%] opacity-80" />
      <span
        data-k="obj"
        className="absolute top-[28%] left-[44%] block w-[38%] origin-[50%_25%]"
      >
        <Obj name="key" lazy />
      </span>
      <Tag
        className="bottom-[22%] left-[7%] font-mono"
        icon={<Terminal className="size-4" />}
      >
        fn run(env, target)
      </Tag>
      <Tag
        dark
        data-k="ok"
        className="bottom-[9%] left-[7%] bg-tide opacity-0"
        icon={<Check className="size-4" />}
      >
        Touches only the target
      </Tag>
      <Sparks
        at={[
          [30, 40, 18, 1.0],
          [80, 30, 14, 1.15],
          [70, 62, 20, 1.3],
        ]}
      />
    </Scene>
  )
}

function KeeperScene() {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('beam'),
        { rotation: 0, opacity: 1 },
        { rotation: 360, duration: 6, ease: 'none' },
        0,
      )
      ;[0, 1, 2].forEach((i) => {
        const at = 1 + i * 1.6
        tl.to(
          k(`w${i}`),
          {
            backgroundColor: '#a9e4f7',
            scale: 1.06,
            duration: 0.2,
            ease: 'power2.out',
          },
          at,
        ).to(
          k(`w${i}`),
          { backgroundColor: '#ffffff', scale: 1, duration: 0.6, ease: sine },
          at + 0.5,
        )
      })
      seq(tl, k('obj'), [
        [3, { y: -6 }],
        [3, { y: 0 }],
      ])
    },
    6,
    1.2,
  )
  return (
    <Scene sceneRef={ref} className="field-abyss">
      <span className="pointer-events-none absolute top-[38%] left-[62%] aspect-square w-[190%] -translate-x-1/2 -translate-y-1/2">
        <span data-k="beam" className="air-beam block size-full opacity-0" />
      </span>
      <span
        data-k="obj"
        className="absolute top-[33%] left-[46%] block w-[32%]"
      >
        <Obj name="lighthouse" lazy />
      </span>
      {[0, 1, 2].map((i) => (
        <Tag
          key={i}
          data-k={`w${i}`}
          className="left-[7%]"
          style={{ top: `${44 + i * 12}%` }}
          icon={<Layers className="size-4" />}
        >
          Pool {i}
        </Tag>
      ))}
    </Scene>
  )
}

function RegistryScene({
  name,
  version,
  hash,
}: {
  name: string
  version: string
  hash: string
}) {
  const ref = useScene(
    (tl, q) => {
      q(k('row')).forEach((el, i) => {
        tl.fromTo(
          el,
          { opacity: 0, y: 10 },
          { opacity: 1, y: 0, duration: 0.35, ease: 'power2.out' },
          0.2 + i * 0.3,
        )
      })
      tl.fromTo(
        k('seal'),
        { y: -140, rotation: -20, scale: 1.2, opacity: 0 },
        {
          y: 0,
          rotation: -8,
          scale: 1,
          opacity: 1,
          duration: 0.35,
          ease: 'power4.in',
        },
        1.3,
      )
        .to(k('seal'), { scaleY: 0.9, scaleX: 1.08, duration: 0.08 }, 1.65)
        .to(
          k('seal'),
          { scaleY: 1, scaleX: 1, duration: 0.5, ease: 'elastic.out(1,0.4)' },
          1.73,
        )
      pop(tl, k('card'), 1.65, 0.97)
      tl.to([...q(k('row')), k('seal')], { opacity: 0, duration: 0.3 }, 4.2)
    },
    4.6,
    2.6,
  )
  const rows: Array<[string, string]> = [
    ['Name', name],
    ['Wasm', hash],
    ['Version', version],
  ]
  return (
    <Scene sceneRef={ref} className="bg-sky">
      <div
        data-k="card"
        className="absolute top-[36%] right-[8%] left-[8%] rounded-[28px] bg-white p-5 shadow-[0_18px_40px_rgba(11,42,61,0.2)]"
      >
        {rows.map(([a, b]) => (
          <div
            key={a}
            data-k="row"
            className="flex justify-between border-b border-sky py-3 text-lg last:border-0"
          >
            <span className="text-tide">{a}</span>
            <span className="font-semibold text-abyss">{b}</span>
          </div>
        ))}
      </div>
      <span
        data-k="seal"
        className="absolute top-[66%] left-[56%] block w-[34%] opacity-0"
      >
        <Obj name="seal" lazy />
      </span>
      <Sparks
        at={[
          [44, 72, 18, 1.7],
          [90, 64, 22, 1.75],
          [70, 92, 14, 1.85],
        ]}
        className="text-white"
      />
    </Scene>
  )
}

/* Row 3: the safeguards. */

function TimelockScene({ delay }: { delay: number }) {
  const ref = useScene(
    (tl, q) => {
      tl.fromTo(
        k('obj'),
        { rotation: 0 },
        { rotation: 180, duration: 0.8, ease: 'power3.inOut' },
        0.2,
      )
      count(tl, q(k('sec')), delay, 0, 1, 3.6, 'none')
      inOut(tl, k('go'), 4.7, 0.9, { y: 12, scale: 0.92 })
    },
    6,
    2.4,
  )
  return (
    <Scene sceneRef={ref} className="fld-mist">
      <span
        data-k="obj"
        className="absolute top-[30%] left-[58%] block w-[26%]"
      >
        <Obj name="hourglass" lazy />
      </span>
      <div className="absolute bottom-[12%] left-[8%] text-abyss">
        <p className="text-[96px] leading-none font-semibold tracking-tight">
          <span data-k="sec">{delay}</span>
          <span className="ml-1 text-3xl text-tide">s</span>
        </p>
        <p className="mt-2 text-lg text-tide">before a patch can apply</p>
      </div>
      <Tag
        dark
        data-k="go"
        className="top-[40%] left-[8%] opacity-0"
        icon={<Timer className="size-4" />}
      >
        apply_patch ready
      </Tag>
    </Scene>
  )
}

function GateScene({ hash }: { hash: string }) {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('scan'),
        { xPercent: -120, opacity: 1 },
        { xPercent: 420, duration: 1.2, ease: 'power2.inOut' },
        0.3,
      )
      ;['c0', 'c1'].forEach((c, i) => {
        tl.fromTo(
          k(c),
          { scale: 0, opacity: 0 },
          { scale: 1, opacity: 1, duration: 0.35, ease: 'back.out(3)' },
          0.9 + i * 0.25,
        ).to(k(c), { opacity: 0, scale: 0.6, duration: 0.3 }, 3.8)
      })
      inOut(tl, k('ok'), 1.6, 1.9)
    },
    4.4,
    2.3,
  )
  const row =
    'relative flex items-center justify-between rounded-2xl bg-white px-5 py-4 text-abyss'
  return (
    <Scene sceneRef={ref} className="bg-abyss">
      <div className="absolute top-[36%] right-[8%] left-[8%] space-y-3 overflow-hidden rounded-[28px] p-0">
        {[
          ['Proposed', 'c0'],
          ['Registry', 'c1'],
        ].map(([label, c]) => (
          <div key={label} className={row}>
            <span>
              <span className="block text-sm text-tide">{label}</span>
              <span className="font-mono text-lg font-semibold">{hash}</span>
            </span>
            <span
              data-k={c}
              className="flex size-9 items-center justify-center rounded-full bg-lagoon opacity-0"
            >
              <Check className="size-5" />
            </span>
          </div>
        ))}
        <span
          data-k="scan"
          className="pointer-events-none absolute inset-y-0 left-0 w-1/4 bg-[linear-gradient(90deg,transparent,rgba(169,228,247,0.75),transparent)] opacity-0"
        />
      </div>
      <Tag
        data-k="ok"
        className="bottom-[12%] left-[8%] opacity-0"
        icon={<ShieldCheck className="size-4" />}
      >
        Listed, patch applies
      </Tag>
      <Sparks
        at={[
          [80, 70, 20, 1.7],
          [60, 84, 14, 1.8],
        ]}
      />
    </Scene>
  )
}

function DrillScene({ ledgers }: { ledgers: number }) {
  const ref = useScene(
    (tl) => {
      seq(
        tl,
        k('bell'),
        [
          [0.05, { rotation: -14 }],
          [0.05, { rotation: 14 }],
          [0.05, { rotation: -12 }],
          [0.05, { rotation: 12 }],
          [0.05, { rotation: -8 }],
          [0.05, { rotation: 8 }],
          [0.1, { rotation: 0 }],
        ],
        0.2,
        'none',
      )
      inOut(tl, k('n1'), 0.3, 3.4, { y: -20, scale: 0.95 })
      inOut(tl, k('n2'), 1.0, 2.7, { y: -20, scale: 0.95 })
      tl.fromTo(
        k('big'),
        { opacity: 0, scale: 0.6 },
        { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(2.4)' },
        1.8,
      ).to(k('big'), { opacity: 0, duration: 0.3 }, 4.2)
    },
    4.8,
    2.6,
  )
  const note =
    'absolute right-[7%] left-[7%] flex items-center gap-3 rounded-[22px] bg-white px-4 py-3.5 text-abyss opacity-0 shadow-[0_10px_24px_rgba(5,20,32,0.25)]'
  return (
    <Scene sceneRef={ref} className="bg-tide">
      <span
        data-k="bell"
        className="absolute right-[7%] bottom-[7%] block w-[30%] origin-top"
      >
        <Obj name="bell" lazy />
      </span>
      <div data-k="n1" className={`${note} top-[34%]`}>
        <span className="flex size-9 items-center justify-center rounded-full bg-abyss text-mist">
          <Zap className="size-4" />
        </span>
        <span>
          <span className="block font-semibold">Thief drains production</span>
          <span className="text-sm text-tide">drill, testnet</span>
        </span>
      </div>
      <div data-k="n2" className={`${note} top-[49%]`}>
        <span className="flex size-9 items-center justify-center rounded-full bg-lagoon">
          <ShieldCheck className="size-4" />
        </span>
        <span>
          <span className="block font-semibold">Keeper trips the fleet</span>
          <span className="text-sm text-tide">no key needed</span>
        </span>
      </div>
      <div
        data-k="big"
        className="absolute bottom-[8%] left-[8%] text-mist opacity-0"
      >
        <p className="text-[84px] leading-none font-semibold">{ledgers}</p>
        <p className="text-lg">ledgers to freeze</p>
      </div>
    </Scene>
  )
}

function KeepaliveScene({ ttl }: { ttl: number | undefined }) {
  const ref = useScene(
    (tl, q) => {
      tl.fromTo(
        k('fill'),
        { scaleX: 0.15 },
        { scaleX: 1, duration: 2.2, ease: 'power2.inOut' },
        0.3,
      )
      if (ttl) count(tl, q(k('ttl')), 0, ttl, 0.3, 2.2, 'power2.inOut')
      seq(
        tl,
        k('glow'),
        [
          [0.6, { opacity: 0.9, scale: 1.1 }],
          [0.6, { opacity: 0.4, scale: 1 }],
          [0.6, { opacity: 0.9, scale: 1.1 }],
          [1, { opacity: 0, scale: 1 }],
        ],
        0.3,
      )
      inOut(tl, k('tag'), 2.7, 1.4)
      tl.to(k('fill'), { scaleX: 0.15, duration: 0.5, ease: sine }, 4.5)
    },
    5.2,
    3.0,
  )
  return (
    <Scene sceneRef={ref} className="fld-lagoon">
      <span
        data-k="glow"
        className="absolute top-[28%] left-[50%] aspect-square w-[46%] rounded-full bg-[radial-gradient(closest-side,#e6f8ff,transparent)] opacity-0"
      />
      <span className="absolute top-[30%] left-[57%] block w-[24%]">
        <Obj name="battery" lazy />
      </span>
      <div className="absolute right-[8%] bottom-[10%] left-[8%] rounded-[24px] bg-white p-5 text-abyss shadow-[0_14px_30px_rgba(5,20,32,0.25)]">
        <p className="text-sm text-tide">Shortest TTL left</p>
        <p className="text-3xl font-semibold">
          <span data-k="ttl">{ttl ? n(ttl) : 'reading'}</span> ledgers
        </p>
        <div className="mt-3 h-3 overflow-hidden rounded-full bg-mist">
          <span
            data-k="fill"
            className="block h-full origin-left rounded-full bg-lagoon"
          />
        </div>
      </div>
      <Tag
        dark
        data-k="tag"
        className="top-[46%] left-[7%] opacity-0"
        icon={<Terminal className="size-4" />}
      >
        bump, anyone can
      </Tag>
    </Scene>
  )
}

function AuditScene() {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('lens'),
        { x: -40, y: 30, rotation: -10 },
        { x: 150, y: 90, rotation: 6, duration: 1.4, ease: sine },
        0.1,
      ).to(
        k('lens'),
        { x: -40, y: 30, rotation: -10, duration: 1.6, ease: sine },
        2.8,
      )
      ;['s0', 's1'].forEach((s, i) => {
        tl.fromTo(
          k(s),
          { scale: 1.8, rotation: -20, opacity: 0 },
          {
            scale: 1,
            rotation: -10,
            opacity: 1,
            duration: 0.25,
            ease: 'power4.in',
          },
          0.8 + i * 0.6,
        ).to(k(s), { opacity: 0, duration: 0.3 }, 4)
      })
    },
    4.6,
    2.2,
  )
  return (
    <Scene sceneRef={ref} className="bg-white">
      <div className="absolute top-[36%] right-[8%] left-[8%] rounded-[28px] bg-mist p-5">
        {[
          ['H-1', 'Fake fall, empty pool'],
          ['H-2', 'Dust freeze'],
        ].map(([id, what], i) => (
          <div
            key={id}
            className="relative flex items-center gap-3 border-b border-sky py-4 last:border-0"
          >
            <span className="rounded-full bg-abyss px-3 py-1 text-sm font-semibold text-mist">
              {id}
            </span>
            <span className="text-lg text-abyss">{what}</span>
            <span
              data-k={`s${i}`}
              className="absolute right-1 rounded-lg border-[3px] border-tide px-2 py-0.5 text-sm font-bold tracking-widest text-tide opacity-0"
            >
              FIXED
            </span>
          </div>
        ))}
      </div>
      <span
        data-k="lens"
        className="absolute top-[52%] left-[4%] block w-[34%]"
      >
        <Obj name="lens" lazy />
      </span>
      <Sparks
        at={[
          [84, 44, 16, 0.9],
          [84, 58, 14, 1.5],
        ]}
        className="text-lagoon"
      />
    </Scene>
  )
}

function useData() {
  const p = useProofs()
  const ledger = (re: RegExp) =>
    p.transactions.find((t) => re.test(t.label))?.ledger ?? 0
  return {
    p,
    bounty: formatUnits(p.bounty),
    commit: ledger(/^commit \(hunter\)/),
    deploy: ledger(/^deploy exploit/),
  }
}

/** Row 1. Every value comes from the recorded proofs. */
export function useClaimFlow(): Array<RowCard> {
  const { p, bounty, commit, deploy } = useData()
  return [
    {
      title: 'Commit',
      tone: 'light',
      fact: 'The first hunter to commit to an exploit owns it.',
      scene: <CommitScene ledger={commit} />,
    },
    {
      title: 'Deploy',
      fact: 'Your exploit goes on chain one ledger after the commit.',
      scene: <DeployScene ledger={deploy} />,
    },
    {
      title: 'Claim',
      fact: `One call drains the decoy and pays ${bounty} XLM.`,
      scene: <ClaimScene bounty={bounty} />,
    },
    {
      title: 'Freeze',
      tone: 'light',
      fact: 'Swap and deposit refuse. LP withdraw stays open.',
      scene: <FreezeScene versions={p.demo.after.versions} />,
    },
    {
      title: 'LP exit',
      tone: 'light',
      fact: 'Swaps refuse with #1000. Withdraw keeps working.',
      scene: <ExitScene />,
    },
  ]
}

/** Row 2. The hunter kit. */
export function useHunterKit(): Array<RowCard> {
  const { p, bounty } = useData()
  const state = useStatus().data?.data.status.state
  return [
    {
      title: 'Plugin',
      fact: 'stellar decoy hunt commits, deploys, simulates and claims.',
      scene: (
        <PluginScene
          bounty={bounty}
          live={state === 'frozen' ? 'frozen' : 'armed'}
        />
      ),
    },
    {
      title: 'Skill',
      tone: 'light',
      fact: 'The decoy-hunter Stellar Skill drives an agent end to end.',
      scene: <SkillScene />,
    },
    {
      title: 'Reference exploit',
      fact: 'stellar decoy scaffold copies it. Change what run does.',
      scene: <KeyScene />,
    },
    {
      title: 'Keeper',
      fact: 'Anyone can trip a breach. The fleet freezes in ledgers.',
      scene: <KeeperScene />,
    },
    {
      title: 'Registry',
      tone: 'light',
      fact: 'Patches come only from hashes the Registry lists.',
      scene: (
        <RegistryScene
          name={p.registryName}
          version={p.lifecycle.publishedVersion}
          hash={shorten(p.lifecycle.patchedHash, 4, 4)}
        />
      ),
    },
  ]
}

/** Row 3. Patched by the Registry. */
export function useSafeguards(): Array<RowCard> {
  const { p } = useData()
  const ttl = useStatus().data?.data.ttl.minLedgersLeft
  return [
    {
      title: 'Timelock',
      tone: 'light',
      fact: `A patch waits ${p.patchDelaySecs} seconds before it can apply.`,
      scene: <TimelockScene delay={p.patchDelaySecs} />,
    },
    {
      title: 'Registry gate',
      fact: 'Only a hash the Registry lists for that version applies.',
      scene: <GateScene hash={shorten(p.lifecycle.patchedHash, 6, 4)} />,
    },
    {
      title: 'Keeper drill',
      fact: 'A thief drains production. The keeper trips the fleet.',
      scene: <DrillScene ledgers={p.breachDrill.ledgersToFreeze} />,
    },
    {
      title: 'Keepalive',
      fact: 'Anyone can bump TTLs. No key from us is involved.',
      scene: <KeepaliveScene ttl={typeof ttl === 'number' ? ttl : undefined} />,
    },
    {
      title: 'Audit',
      tone: 'light',
      fact: 'An AI security review found two High issues. Both are fixed and tested.',
      scene: <AuditScene />,
    },
  ]
}
