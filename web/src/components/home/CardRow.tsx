import { useEffect, useRef, useState } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import AirCard from '@/components/cards/AirCard'
import LabelPill from '@/components/ui/LabelPill'

gsap.registerPlugin(ScrollTrigger)

export interface RowCard {
  title: string
  fact: React.ReactNode
  scene: React.ReactNode
  tone?: 'light' | 'dark'
}

const PEEK = 24
const VISIBLE = 3

const arrow =
  'inline-flex size-10 items-center justify-center rounded-full text-abyss transition-[background-color,opacity] duration-[400ms] ease-spring enabled:hover:bg-sky disabled:opacity-35'

/** Row of airbrush cards: stack-and-fan on entry, then a 3-wide window with a peeking 4th card. */
export default function CardRow({
  label,
  cards,
}: {
  label: string
  cards: Array<RowCard>
}) {
  const list = useRef<HTMLUListElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const [index, setIndex] = useState(0)
  const max = Math.max(0, cards.length - VISIBLE)

  useEffect(() => {
    const el = list.current
    if (!el) return
    const items = gsap.utils.toArray<HTMLElement>(el.children)
    const mm = gsap.matchMedia()
    mm.add(
      '(min-width: 1024px) and (prefers-reduced-motion: no-preference)',
      () => {
        const anchor = items[1]
        const rect = anchor.getBoundingClientRect()
        const center = rect.left + rect.width / 2
        gsap.set(items, {
          x: (i, t: HTMLElement) => {
            const r = t.getBoundingClientRect()
            return center - (r.left + r.width / 2) + (i - 1) * PEEK
          },
          zIndex: (i) => items.length - Math.abs(i - 1),
          scale: (i) => (i === 1 ? 1 : 0.97),
        })
        const head = headRef.current
        if (head) gsap.set(head, { opacity: 0, y: 8, pointerEvents: 'none' })
        // The label and arrows join the fan, so they never sit on the pinned heading.
        const tl = gsap
          .timeline({ paused: true })
          // Reference: target at ~345 ms, ~3% overshoot, settled by ~780 ms.
          .to(
            items,
            { x: 0, scale: 1, duration: 0.8, ease: 'back.out(0.9)' },
            0,
          )
        if (head) {
          tl.to(
            head,
            { opacity: 1, y: 0, duration: 0.4, ease: 'power4.out' },
            0,
          )
        }
        const reveal = (on: boolean) => {
          if (head) head.style.pointerEvents = on ? 'auto' : 'none'
          if (on) tl.play()
          else tl.reverse()
        }
        const st = ScrollTrigger.create({
          trigger: el,
          start: 'top 45%',
          onEnter: () => reveal(true),
          onLeaveBack: () => reveal(false),
        })
        return () => {
          st.kill()
          tl.kill()
          if (head)
            gsap.set(head, { clearProps: 'opacity,transform,pointerEvents' })
        }
      },
    )
    mm.add(
      '(max-width: 1023px) and (prefers-reduced-motion: no-preference)',
      () => {
        gsap.from(items, {
          y: 32,
          opacity: 0,
          duration: 0.8,
          ease: 'power3.out',
          stagger: 0.08,
          scrollTrigger: { trigger: el, start: 'top 85%', once: true },
        })
      },
    )
    return () => mm.revert()
  }, [])

  // Slide by one card plus gap. Reference spring: ~694 ms to target, ~0.9% overshoot, settled ~1235 ms.
  useEffect(() => {
    const el = list.current
    if (!el || !window.matchMedia('(min-width: 1024px)').matches) return
    const first = el.children[0] as HTMLElement | undefined
    const second = el.children[1] as HTMLElement | undefined
    if (!first || !second) return
    const step = second.offsetLeft - first.offsetLeft
    const reduced = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches
    const target = -index * step
    const from = Number(gsap.getProperty(el, 'x'))
    gsap.killTweensOf(el)
    if (reduced) {
      gsap.set(el, { x: target })
      return
    }
    const over = Math.sign(target - from) * Math.abs(target - from) * 0.009
    gsap
      .timeline()
      .to(el, { x: target + over, duration: 1.05, ease: 'power2.out' })
      .to(el, { x: target, duration: 0.25, ease: 'sine.inOut' })
  }, [index])

  return (
    <div className="relative z-10 mt-12 scroll-mt-[120px] sm:mt-16 lg:mt-[400px]">
      <div ref={headRef} className="mb-6 flex items-center justify-between">
        <LabelPill as="span">{label}</LabelPill>
        {max > 0 && (
          <div className="hidden items-center gap-1 rounded-full bg-white p-1 lg:flex">
            <button
              type="button"
              aria-label="Previous slide"
              disabled={index === 0}
              onClick={() => setIndex((i) => Math.max(0, i - 1))}
              className={arrow}
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Next slide"
              disabled={index === max}
              onClick={() => setIndex((i) => Math.min(max, i + 1))}
              className={arrow}
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      <ul
        ref={list}
        className="-mx-5 flex snap-x snap-mandatory scroll-px-5 gap-4 sm:scroll-px-12 overflow-x-auto px-5 pb-2 [scrollbar-width:none] sm:-mx-12 sm:px-12 lg:mx-0 lg:snap-none lg:gap-8 lg:overflow-visible lg:px-0 lg:pb-0 [&::-webkit-scrollbar]:hidden"
      >
        {cards.map((c) => (
          <AirCard
            key={c.title}
            title={c.title}
            fact={c.fact}
            scene={c.scene}
            tone={c.tone}
            className="w-[82%] shrink-0 snap-start sm:w-[60%] lg:w-[calc((100%-4rem)/3)]"
          />
        ))}
      </ul>
    </div>
  )
}
