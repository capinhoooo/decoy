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

