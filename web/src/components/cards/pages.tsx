import {
  BadgeCheck,
  Check,
  Coins,
  Hash,
  Layers,
  Lock,
  Timer,
  Zap,
} from 'lucide-react'
import type { RowCard } from '@/components/home/CardRow'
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

const k = (key: string) => `[data-k="${key}"]`
const n = (v: number) => v.toLocaleString('en-US')

/* /hunt: three steps, each with its own object. */

function EnvelopeScene() {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('obj'),
        { y: -60, rotation: -12, opacity: 0 },
        {
          y: 0,
          rotation: -4,
          opacity: 1,
          duration: 0.7,
          ease: 'back.out(1.8)',
        },
        0.2,
      )
        .to(k('obj'), { rotation: 0, duration: 1.4, ease: sine }, 0.9)
        .to(
          k('obj'),
          { y: -60, rotation: 8, opacity: 0, duration: 0.5, ease: 'power2.in' },
          4,
        )
      inOut(tl, k('salt'), 1, 2.4, { x: -16, scale: 0.94 })
      seq(tl, '[data-disc]', [
        [2.2, { xPercent: 18, scale: 1.06 }],
        [2.2, { xPercent: 0, scale: 1 }],
      ])
    },
    4.6,
    2.0,
  )
  return (
    <Scene sceneRef={ref} className="fld-sky">
      <Disc className="top-[34%] -right-[40%] w-[110%] opacity-70" />
      <span
        data-k="obj"
        className="absolute top-[34%] left-[24%] block w-[62%]"
      >
        <Obj name="envelope" />
      </span>
      <Tag
        data-k="salt"
        className="bottom-[12%] left-[8%] opacity-0"
        icon={<Lock className="size-4" />}
      >
        Salt stays in your browser
      </Tag>
      <Sparks
        at={[
          [22, 40, 16, 0.85],
          [84, 64, 22, 0.95],
          [60, 30, 12, 1.1],
        ]}
      />
    </Scene>
  )
}

function PlugScene() {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('obj'),
        { x: -70 },
        { x: 0, duration: 0.8, ease: 'power3.inOut' },
        0.3,
      )
        .fromTo(
          k('flash'),
          { opacity: 0, scale: 0.4 },
          { opacity: 1, scale: 1.3, duration: 0.25, ease: 'power2.out' },
          1.1,
        )
        .to(k('flash'), { opacity: 0, duration: 0.6 }, 1.35)
        .to(k('obj'), { x: -70, duration: 0.8, ease: 'power3.inOut' }, 3.8)
      pop(tl, k('socket'), 1.1, 1.06)
      inOut(tl, k('ok'), 1.4, 1.8)
    },
    4.8,
    2.0,
  )
  return (
    <Scene sceneRef={ref} className="field-tide">
      <div
        data-k="socket"
        className="absolute top-[47%] right-[8%] flex h-[18%] w-[22%] items-center justify-center gap-3 rounded-[22px] bg-abyss shadow-[0_10px_24px_rgba(5,20,32,0.35)]"
      >
        <span className="h-7 w-2.5 rounded-full bg-deep" />
        <span className="h-7 w-2.5 rounded-full bg-deep" />
      </div>
      <span
        data-k="flash"
        className="absolute top-[42%] right-[18%] aspect-square w-[28%] rounded-full bg-[radial-gradient(closest-side,#ffffff,rgba(169,228,247,0.5)_50%,transparent)] opacity-0"
      />
      <span data-k="obj" className="absolute top-[38%] left-[8%] block w-[58%]">
        <Obj name="plug" />
      </span>
      <Tag
        data-k="ok"
        className="bottom-[12%] left-[8%] opacity-0"
        icon={<BadgeCheck className="size-4" />}
      >
        Deployed, one ledger on
      </Tag>
      <Sparks
        at={[
          [70, 40, 18, 1.15],
          [88, 70, 14, 1.25],
        ]}
      />
    </Scene>
  )
}

function VaultScene({ bounty }: { bounty: string }) {
  const ref = useScene(
    (tl, q) => {
      tl.set(
        k('obj'),
        { transformPerspective: 900, transformOrigin: '8% 50%' },
        0,
      )
        .to(
          k('obj'),
          { rotationY: -38, duration: 0.9, ease: 'power3.inOut' },
          0.4,
        )
        .fromTo(
          k('glow'),
          { opacity: 0, scale: 0.6 },
          { opacity: 1, scale: 1, duration: 0.8, ease: 'power2.out' },
          0.7,
        )
        .to(
          k('obj'),
          { rotationY: 0, duration: 0.9, ease: 'power3.inOut' },
          3.7,
        )
        .to(k('glow'), { opacity: 0, duration: 0.6 }, 3.7)
      tl.fromTo(
        k('big'),
        { opacity: 0, y: 14 },
        { opacity: 1, y: 0, duration: 0.45, ease: 'back.out(2)' },
        1.1,
      ).to(k('big'), { opacity: 0, duration: 0.3 }, 3.6)
      count(tl, q(k('amt')), 0, Number(bounty.replace(/,/g, '')) || 0, 1.1, 0.9)
    },
    4.8,
    2.2,
  )
  return (
    <Scene sceneRef={ref} className="field-abyss">
      <span
        data-k="glow"
        className="absolute top-[32%] left-[30%] aspect-square w-[60%] rounded-full bg-[radial-gradient(closest-side,#e6f8ff,rgba(77,182,214,0.5)_50%,transparent)] opacity-0"
      />
      <span
        data-k="obj"
        className="absolute top-[30%] left-[30%] block w-[56%]"
      >
        <Obj name="vault" />
      </span>
      <div
        data-k="big"
        className="absolute bottom-[8%] left-[8%] text-mist opacity-0"
      >
        <p className="text-[72px] leading-none font-semibold tracking-tight">
          +<span data-k="amt">{bounty}</span>
        </p>
        <p className="text-lg">XLM to the hunter</p>
      </div>
      <Sparks
        at={[
          [30, 40, 20, 1.2],
          [80, 36, 14, 1.35],
          [60, 70, 18, 1.5],
        ]}
      />
    </Scene>
  )
}

export function useHuntCards(bounty: string): Array<RowCard> {
  return [
    {
      title: 'Commit',
      tone: 'light',
      fact: 'Bind your address, exploit and salt. First commit wins.',
      scene: <EnvelopeScene />,
    },
    {
      title: 'Deploy',
      fact: 'Your exploit goes on chain after the commit.',
      scene: <PlugScene />,
    },
    {
      title: 'Claim',
      fact: 'The contract pays the bounty on proof.',
      scene: <VaultScene bounty={bounty} />,
    },
  ]
}

/* /proofs highlights. */

export function ProofClaimScene({
  tx,
  ledger,
}: {
  tx: string
  ledger?: number
}) {
  const ref = useScene(
    (tl) => {
      tl.set(k('obj'), { transformPerspective: 800 }, 0).fromTo(
        k('obj'),
        { rotationY: 0 },
        { rotationY: 360, duration: 1.4, ease: 'power2.inOut' },
        0.3,
      )
      seq(
        tl,
        k('obj'),
        [
          [0.7, { y: -16 }],
          [0.7, { y: 0 }],
        ],
        0.3,
      )
      inOut(tl, k('tx'), 1.5, 2.2, { y: 12, scale: 0.94 })
      seq(tl, '[data-disc]', [
        [2.2, { yPercent: -16, scale: 1.08 }],
        [2.2, { yPercent: 0, scale: 1 }],
      ])
    },
    4.4,
    2.4,
  )
  return (
    <Scene sceneRef={ref} className="field-abyss">
      <Disc className="top-[40%] -left-[20%] w-[120%] opacity-75" />
      <span
        data-k="obj"
        className="absolute top-[32%] left-[30%] block w-[46%]"
      >
        <Obj name="gem" />
      </span>
      <Tag
        data-k="tx"
        className="bottom-[10%] left-[8%] font-mono opacity-0"
        icon={<Hash className="size-4" />}
      >
        {tx}
        {ledger ? (
          <span className="font-sans text-tide">at {n(ledger)}</span>
        ) : null}
      </Tag>
      <Sparks
        at={[
          [24, 40, 20, 1.6],
          [80, 34, 14, 1.7],
          [76, 66, 22, 1.8],
        ]}
      />
    </Scene>
  )
}

export function ProofStampScene({ label }: { label: string }) {
  const ref = useScene(
    (tl) => {
      tl.to(
        k('obj'),
        { y: -40, rotation: -6, duration: 0.7, ease: 'power2.out' },
        0.2,
      )
        .to(
          k('obj'),
          { y: 0, rotation: 0, duration: 0.2, ease: 'power4.in' },
          0.9,
        )
        .fromTo(
          k('mark'),
          { opacity: 0, scale: 1.4 },
          { opacity: 1, scale: 1, duration: 0.25, ease: 'power3.out' },
          1.08,
        )
        .to(k('mark'), { opacity: 0, duration: 0.4 }, 3.9)
      pop(tl, k('doc'), 1.08, 0.97)
    },
    4.4,
    2.0,
  )
  return (
    <Scene sceneRef={ref} className="bg-sky">
      <div
        data-k="doc"
        className="absolute top-[52%] right-[8%] -bottom-[6%] left-[8%] rounded-[28px] bg-white p-6 shadow-[0_18px_40px_rgba(11,42,61,0.2)]"
      >
        <p className="text-sm text-tide">Stellar Registry</p>
        <span
          data-k="mark"
          className="mt-4 inline-block -rotate-6 rounded-xl border-[3px] border-tide px-3 py-1.5 font-mono text-lg font-bold text-tide opacity-0"
        >
          {label}
        </span>
      </div>
      <span
        data-k="obj"
        className="absolute top-[24%] left-[50%] block w-[34%]"
      >
        <Obj name="stamp" />
      </span>
      <Sparks
        at={[
          [30, 66, 18, 1.1],
          [86, 60, 14, 1.15],
        ]}
        className="text-tide"
      />
    </Scene>
  )
}

export function ProofDrillsScene({ a, b }: { a: number; b: number }) {
  const ref = useScene(
    (tl) => {
      tl.fromTo(
        k('ring'),
        { strokeDashoffset: 302 },
        { strokeDashoffset: 0, duration: 2.4, ease: 'power1.inOut' },
        0.2,
      )
        .to(k('ring'), { opacity: 0, duration: 0.3 }, 4.1)
        .set(k('ring'), { opacity: 1, strokeDashoffset: 302 }, 4.5)
      seq(
        tl,
        k('obj'),
        [
          [0.06, { rotation: -6 }],
          [0.06, { rotation: 6 }],
          [0.1, { rotation: 0 }],
        ],
        2.6,
        'none',
      )
      inOut(tl, k('a'), 0.8, 3, { x: -14, scale: 0.94 })
      inOut(tl, k('b'), 1.4, 2.4, { x: -14, scale: 0.94 })
    },
    4.6,
    2.8,
  )
  return (
    <Scene sceneRef={ref} className="field-tide">
      <svg
        viewBox="0 0 120 120"
        className="absolute top-[30%] left-[42%] w-[50%] -rotate-90"
      >
        <circle
          cx="60"
          cy="60"
          r="48"
          fill="none"
          stroke="#104e6f"
          strokeWidth="6"
        />
        <circle
          data-k="ring"
          cx="60"
          cy="60"
          r="48"
          fill="none"
          stroke="#a9e4f7"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray="302"
          strokeDashoffset="302"
        />
      </svg>
      <span
        data-k="obj"
        className="absolute top-[34%] left-[52%] block w-[30%]"
      >
        <Obj name="stopwatch" />
      </span>
      <Tag
        data-k="a"
        className="top-[70%] left-[7%] opacity-0"
        icon={<Timer className="size-4" />}
      >
        Breach drill, {a} ledgers
      </Tag>
      <Tag
        dark
        data-k="b"
        className="top-[82%] left-[7%] opacity-0"
        icon={<Zap className="size-4" />}
      >
        Standalone, {b} ledgers
      </Tag>
    </Scene>
  )
}

/* /fleet and /lp: one object and story per pool. */

const swapState = (paused: boolean | null) =>
  paused === null ? 'unknown' : paused ? 'refused' : 'open'

export interface PoolFacts {
  index: number
  role: string
  version: string
  reserves: string
  /** null when the chain read failed. */
  paused: boolean | null
}

function DuckScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl) => {
      seq(tl, k('obj'), [
        [1.1, { y: -8, rotation: -4 }],
        [1.1, { y: 2, rotation: 3 }],
        [1.1, { y: -6, rotation: -2 }],
        [1.1, { y: 0, rotation: 0 }],
      ])
      ;[0, 1].forEach((i) => {
        tl.fromTo(
          k(`r${i}`),
          { scale: 0.5, opacity: 0.8 },
          { scale: 1.8, opacity: 0, duration: 2.2, ease: 'power2.out' },
          i * 2.2,
        )
      })
      inOut(tl, k('v'), 0.6, 2.6, { y: 12, scale: 0.94 })
    },
    4.4,
    1.5,
  )
  return (
    <Scene sceneRef={ref} className="fld-sky">
      {[0, 1].map((i) => (
        <span
          key={i}
          data-k={`r${i}`}
          className="absolute top-[66%] left-[22%] aspect-[3/1] w-[60%] rounded-[50%] border-2 border-white opacity-0"
        />
      ))}
      <span
        data-k="obj"
        className="absolute top-[44%] left-[20%] block w-[64%]"
      >
        <Obj name="duck" />
      </span>
      <Tag
        data-k="v"
        className="bottom-[9%] left-[8%] opacity-0"
        icon={<Layers className="size-4" />}
      >
        Bait pool, version {pool.version}
      </Tag>
      <Sparks
        at={[
          [82, 44, 16, 0.9],
          [18, 56, 12, 2.6],
        ]}
      />
    </Scene>
  )
}

function CoinsScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl) => {
      tl.set(k('obj'), { transformPerspective: 800 }, 0)
      seq(tl, k('obj'), [
        [1.2, { y: -10, rotationY: 14 }],
        [1.2, { y: 0, rotationY: -10 }],
        [1.2, { y: -6, rotationY: 6 }],
        [1.2, { y: 0, rotationY: 0 }],
      ])
      inOut(tl, k('res'), 0.5, 3.2, { x: -14, scale: 0.94 })
      seq(tl, '[data-disc]', [
        [2.4, { xPercent: -18, opacity: 0.9 }],
        [2.4, { xPercent: 0, opacity: 0.7 }],
      ])
    },
    4.8,
    1.6,
  )
  return (
    <Scene sceneRef={ref} className="field-deep">
      <Disc className="top-[28%] -right-[30%] w-[110%] opacity-70" />
      <span
        data-k="obj"
        className="absolute top-[36%] left-[30%] block w-[60%]"
      >
        <Obj name="coins" />
      </span>
      <Tag
        data-k="res"
        className="bottom-[10%] left-[8%] opacity-0"
        icon={<Coins className="size-4" />}
      >
        Reserves {pool.reserves}
      </Tag>
    </Scene>
  )
}

function DropsScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl, q) => {
      q(k('d')).forEach((el, i) => {
        tl.to(
          el,
          { y: -14, duration: 0.5, ease: sine, yoyo: true, repeat: 1 },
          0.2 + i * 0.18,
        )
      })
      seq(tl, k('obj'), [
        [2, { y: -8 }],
        [2, { y: 0 }],
      ])
      inOut(tl, k('v'), 0.6, 2.8, { y: 12, scale: 0.94 })
    },
    4,
    1.6,
  )
  return (
    <Scene sceneRef={ref} className="field-abyss">
      <span
        data-k="obj"
        className="absolute top-[44%] left-[24%] block w-[68%]"
      >
        <Obj name="pools" />
      </span>
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          data-k="d"
          className="absolute top-[38%] size-3 rounded-full bg-sky"
          style={{ left: `${40 + i * 14}%` }}
        />
      ))}
      <Tag
        data-k="v"
        className="bottom-[10%] left-[8%] opacity-0"
        icon={<Layers className="size-4" />}
      >
        Version {pool.version}
      </Tag>
    </Scene>
  )
}

export function FleetPoolScene({ pool }: { pool: PoolFacts }) {
  if (pool.index === 0) return <DuckScene pool={pool} />
  if (pool.index === 1) return <CoinsScene pool={pool} />
  return <DropsScene pool={pool} />
}

function FaucetScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl) => {
      ;[0, 1, 2].forEach((i) => {
        const at = 0.2 + i * 1.3
        tl.fromTo(
          k('drop'),
          { y: 0, opacity: 1, scale: 0.6 },
          { y: 150, scale: 1, duration: 0.6, ease: 'power2.in' },
          at,
        )
          .set(k('drop'), { opacity: 0 }, at + 0.6)
          .fromTo(
            k('ring'),
            { scale: 0.3, opacity: 0.9 },
            { scale: 1.6, opacity: 0, duration: 0.9, ease: 'power2.out' },
            at + 0.6,
          )
      })
      inOut(tl, k('ok'), 0.9, 2.6, { y: 12, scale: 0.94 })
    },
    4.2,
    1.6,
  )
  return (
    <Scene sceneRef={ref} className="fld-mist">
      <span className="absolute top-[28%] left-[16%] block w-[50%]">
        <Obj name="faucet" />
      </span>
      <span
        data-k="drop"
        className="absolute top-[54%] left-[23%] h-5 w-3.5 rounded-[50%_50%_50%_50%/60%_60%_40%_40%] bg-lagoon opacity-0"
      />
      <span
        data-k="ring"
        className="absolute top-[78%] left-[10%] aspect-[3/1] w-[34%] rounded-[50%] border-2 border-lagoon opacity-0"
      />
      <Tag
        dark
        data-k="ok"
        className="top-[60%] right-[7%] opacity-0"
        icon={<Check className="size-4" />}
      >
        Withdraw, open
      </Tag>
      <Tag
        className="bottom-[8%] right-[7%]"
        icon={<Layers className="size-4" />}
      >
        Swap, {swapState(pool.paused)}
      </Tag>
    </Scene>
  )
}

const RAIN = [14, 26, 40, 56, 70, 84]

function UmbrellaScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl, q) => {
      q(k('rain')).forEach((el, i) => {
        const at = (i * 0.37) % 1.6
        tl.fromTo(
          el,
          { y: -20, opacity: 0.9 },
          { y: 120, duration: 0.7, ease: 'power1.in' },
          at,
        )
          .to(
            el,
            { y: 90, opacity: 0, duration: 0.3, ease: 'power2.out' },
            at + 0.7,
          )
          .fromTo(
            el,
            { y: -20, opacity: 0.9 },
            { y: 120, duration: 0.7, ease: 'power1.in' },
            at + 2,
          )
          .to(
            el,
            { y: 90, opacity: 0, duration: 0.3, ease: 'power2.out' },
            at + 2.7,
          )
      })
      seq(tl, k('obj'), [
        [2, { rotation: -4, y: -4 }],
        [2, { rotation: 0, y: 0 }],
      ])
      inOut(tl, k('ok'), 0.8, 2.6, { y: 12, scale: 0.94 })
    },
    4,
    1.9,
  )
  return (
    <Scene sceneRef={ref} className="fld-lagoon">
      {RAIN.map((x) => (
        <span
          key={x}
          data-k="rain"
          className="absolute top-[30%] h-5 w-1 rounded-full bg-mist/80 opacity-0"
          style={{ left: `${x}%` }}
        />
      ))}
      <span
        data-k="obj"
        className="absolute top-[34%] left-[24%] block w-[52%]"
      >
        <Obj name="umbrella" />
      </span>
      <Tag
        data-k="ok"
        className="bottom-[9%] left-[8%] opacity-0"
        icon={<Check className="size-4" />}
      >
        Withdraw, always open
      </Tag>
      <Tag
        dark
        className="top-[30%] right-[6%]"
        icon={<Layers className="size-4" />}
      >
        Swap, {swapState(pool.paused)}
      </Tag>
    </Scene>
  )
}

function DoorScene({ pool }: { pool: PoolFacts }) {
  const ref = useScene(
    (tl) => {
      seq(
        tl,
        k('glow'),
        [
          [1.2, { opacity: 1, scale: 1.15 }],
          [1.2, { opacity: 0.5, scale: 1 }],
          [1.2, { opacity: 1, scale: 1.1 }],
          [1, { opacity: 0, scale: 1 }],
        ],
        0.2,
      )
      tl.fromTo(
        k('walk'),
        { x: -60, opacity: 0 },
        { x: 40, opacity: 1, duration: 1.4, ease: 'power2.out' },
        0.6,
      ).to(
        k('walk'),
        { x: 90, opacity: 0, duration: 0.6, ease: 'power2.in' },
        3.2,
      )
    },
    4.8,
    1.9,
  )
  return (
    <Scene sceneRef={ref} className="field-deep">
      <span
        data-k="glow"
        className="absolute top-[30%] left-[34%] aspect-square w-[56%] rounded-full bg-[radial-gradient(closest-side,#e6f8ff,rgba(169,228,247,0.4)_50%,transparent)] opacity-0"
      />
      <span className="absolute top-[30%] left-[44%] block w-[32%]">
        <Obj name="door" />
      </span>
      <Tag
        data-k="walk"
        className="bottom-[10%] left-[8%] opacity-0"
        icon={<Check className="size-4" />}
      >
        LP leaves with the funds
      </Tag>
      <Tag
        dark
        className="top-[34%] left-[6%]"
        icon={<Layers className="size-4" />}
      >
        Swap, {swapState(pool.paused)}
      </Tag>
    </Scene>
  )
}

export function LpPoolScene({ pool }: { pool: PoolFacts }) {
  if (pool.index === 0) return <FaucetScene pool={pool} />
  if (pool.index === 1) return <UmbrellaScene pool={pool} />
  return <DoorScene pool={pool} />
}
