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

