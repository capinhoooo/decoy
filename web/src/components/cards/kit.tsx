import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import type { ObjName } from '@/components/cards/objDims'
import { Star4 } from '@/components/cards/stickers'
import { cnm } from '@/utils/style'
import { OBJ_DIMS } from '@/components/cards/objDims'

export type TL = gsap.core.Timeline
export type Q = (sel: string) => Array<HTMLElement>
export const sine = 'sine.inOut'

/**
 * Card scene timeline. The card rests on its `poster` frame, plays from there on
 * hover or focus, pauses in place on leave, plays while in view on touch, and
 * holds the poster frame for reduced motion.
 */
export function useScene(
  build: (tl: TL, q: Q) => void,
  duration: number,
  poster: number,
) {
  const ref = useRef<HTMLDivElement>(null)
  const buildRef = useRef(build)
  buildRef.current = build

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const mm = gsap.matchMedia()
    // GSAP runs this when either condition matches, so both are named.
    mm.add(
      {
        reduce: '(prefers-reduced-motion: reduce)',
        motion: '(prefers-reduced-motion: no-preference)',
      },
      (c) => {
        const host = el.closest<HTMLElement>('[data-story-host]') ?? el
        let tl: TL | undefined
        const ctx = gsap.context(() => {
          const q: Q = (sel) =>
            gsap.utils.toArray<HTMLElement>(el.querySelectorAll(sel))
          tl = gsap.timeline({ paused: true, repeat: -1 })
          buildRef.current(tl, q)
          sparkle(tl, q)
          tl.set({}, {}, duration)
          tl.time(poster)
        }, el)
        if (c.conditions?.reduce) return () => ctx.revert()

        const play = () => tl?.play()
        const pause = () => tl?.pause()
        if (window.matchMedia('(hover: none)').matches) {
          const io = new IntersectionObserver(
            ([e]) => (e.isIntersecting ? play() : pause()),
            { threshold: 0.6 },
          )
          io.observe(host)
          return () => {
            io.disconnect()
            ctx.revert()
          }
        }
        const events = [
          ['pointerenter', play],
          ['pointerleave', pause],
          ['focusin', play],
          ['focusout', pause],
        ] as const
        for (const [e, f] of events) host.addEventListener(e, f)
        return () => {
          for (const [e, f] of events) host.removeEventListener(e, f)
          ctx.revert()
        }
      },
    )
    return () => mm.revert()
  }, [duration, poster])

  return ref
}

/** Sparkles pop 0 to 1 to 0 over 0.5 s at their data-at time. */
function sparkle(tl: TL, q: Q) {
  const sparks = q('[data-spark]')
  if (!sparks.length) return
  tl.set(sparks, { scale: 0, opacity: 1, rotation: 0 }, 0)
  for (const el of sparks) {
    const at = Number(el.dataset.at)
    tl.to(
      el,
      { scale: 1, rotation: 45, duration: 0.25, ease: 'back.out(2)' },
      at,
    )
      .to(
        el,
        { scale: 0, rotation: 90, duration: 0.25, ease: 'power2.in' },
        at + 0.25,
      )
      .set(el, { rotation: 0 }, at + 0.5)
  }
}

/** Tweens one target through consecutive steps starting at `at`. */
export function seq(
  tl: TL,
  target: string,
  steps: Array<[number, gsap.TweenVars]>,
  at = 0,
  ease = sine,
) {
  let t = at
  for (const [d, v] of steps) {
    tl.to(target, { ease, ...v, duration: d }, t)
    t += d
  }
}

/** A quick press and spring back. */
export function pop(tl: TL, target: string, at: number, s = 1.08) {
  tl.to(target, { scale: s, duration: 0.16, ease: 'power2.out' }, at).to(
    target,
    { scale: 1, duration: 0.5, ease: 'back.out(3)' },
    at + 0.16,
  )
}

/** Counts the text of each matched element from `from` to `to`. */
export function count(
  tl: TL,
  els: Array<HTMLElement>,
  from: number,
  to: number,
  at: number,
  d: number,
  ease = 'power2.out',
) {
  const o = { v: from }
  const paint = () => {
    for (const el of els)
      el.textContent = Math.round(o.v).toLocaleString('en-US')
  }
  tl.fromTo(
    o,
    { v: from },
    { v: to, duration: d, ease, onUpdate: paint, onStart: paint },
    at,
  )
}

/** Shows a hidden element with a spring, then hides it again. */
export function inOut(
  tl: TL,
  target: string,
  at: number,
  hold: number,
  from: gsap.TweenVars = { y: 12, scale: 0.92 },
) {
  tl.fromTo(
    target,
    { opacity: 0, ...from },
    {
      opacity: 1,
      y: 0,
      x: 0,
      scale: 1,
      duration: 0.45,
      ease: 'back.out(2.2)',
    },
    at,
  ).to(
    target,
    { opacity: 0, ...from, duration: 0.3, ease: 'power2.in' },
    at + 0.45 + hold,
  )
}

export function Scene({
  sceneRef,
  className,
  children,
}: {
  sceneRef: React.RefObject<HTMLDivElement | null>
  className: string
  children: React.ReactNode
}) {
  return (
    <div
      ref={sceneRef}
      aria-hidden="true"
      className={cnm('absolute inset-0 overflow-hidden', className)}
    >
      {children}
    </div>
  )
}

/** Soft airbrushed disc that drifts behind the object. */
export function Disc({ className }: { className: string }) {
  return (
    <span
      data-disc
      className={cnm(
        'air-disc pointer-events-none absolute aspect-square blur-[40px]',
        className,
      )}
    />
  )
}

/** Airbrush object layer, placed in percent of the card. */
export function Obj({
  name,
  left,
  top,
  width,
  lazy,
  id = 'obj',
}: {
  name: ObjName
  /** Without a placement the image fills its wrapper, which then owns the motion. */
  left?: number
  top?: number
  width?: number
  lazy?: boolean
  id?: string
}) {
  const [w, h] = OBJ_DIMS[name]
  const placed = width !== undefined
  return (
    <img
      data-o={id}
      src={`/art/obj/${name}.webp`}
      alt=""
      width={w}
      height={h}
      loading={lazy ? 'lazy' : undefined}
      decoding="async"
      draggable={false}
      className={cnm(
        'h-auto select-none drop-shadow-[0_16px_26px_rgba(5,20,32,0.28)]',
        placed ? 'absolute' : 'block w-full',
      )}
      style={
        placed
          ? { left: `${left ?? 0}%`, top: `${top ?? 0}%`, width: `${width}%` }
          : undefined
      }
    />
  )
}

/** [left %, top %, size px, at s]. */
export function Sparks({
  at,
  className = 'text-white',
}: {
  at: Array<[number, number, number, number]>
  className?: string
}) {
  return at.map(([x, y, size, t]) => (
    <span
      key={`${x}-${y}-${t}`}
      data-spark
      data-at={t}
      className={cnm(
        'absolute drop-shadow-[0_0_6px_rgba(230,248,255,0.9)]',
        className,
      )}
      style={{
        left: `${x}%`,
        top: `${y}%`,
        width: size,
        height: size,
      }}
    >
      <Star4 className="size-full" />
    </span>
  ))
}

/** Solid rounded label. Light and dark inks only, never translucent. */
export function Tag({
  children,
  icon,
  dark,
  className,
  ...rest
}: {
  children: React.ReactNode
  icon?: React.ReactNode
  dark?: boolean
  className?: string
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cnm(
        'absolute flex items-center gap-2.5 rounded-full py-2.5 pr-5 pl-3 text-[17px] leading-6 font-semibold whitespace-nowrap shadow-[0_6px_18px_rgba(5,20,32,0.2)]',
        dark ? 'bg-abyss text-mist' : 'bg-white text-abyss',
        className,
      )}
      {...rest}
    >
      {icon && (
        <span
          className={cnm(
            'flex size-8 items-center justify-center rounded-full',
            dark ? 'bg-tide text-mist' : 'bg-sky text-abyss',
          )}
        >
          {icon}
        </span>
      )}
      {children}
    </div>
  )
}
