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

