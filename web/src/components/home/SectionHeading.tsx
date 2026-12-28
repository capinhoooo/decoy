import { useEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import type { LinkProps } from '@tanstack/react-router'
import DecoyMark from '@/components/DecoyMark'
import { cnm } from '@/utils/style'

gsap.registerPlugin(ScrollTrigger)

interface SectionHeadingProps {
  id: string
  before: string
  after: string
  pill: { label: string; to: LinkProps['to'] }
  /** The page's only h1 sets this; every other use stays an h2. */
  as?: 'h1' | 'h2'
  /** Pinned heading sits behind the card row and releases after 330px. */
  className?: string
}

export default function SectionHeading({
  id,
  before,
  after,
  pill,
  as: Heading = 'h2',
  className,
}: SectionHeadingProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const el = wrap.current
    const h = title.current
    if (!el || !h) return
    const mm = gsap.matchMedia()
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.fromTo(
        h,
        { scale: 1 },
        {
          scale: 1.053,
          ease: 'none',
          scrollTrigger: {
            trigger: el,
            // ~170px of scroll at 900px tall, as measured on the reference.
            start: 'top 39%',
            end: 'top 20%',
            scrub: true,
          },
        },
      )
    })
    mm.add(
      '(min-width: 1024px) and (prefers-reduced-motion: no-preference)',
      () => {
        ScrollTrigger.create({
          trigger: el,
          start: 'top 20%',
          end: '+=330',
          pin: true,
          pinSpacing: false,
        })
      },
    )
    return () => mm.revert()
  }, [])

  return (
    <div
      ref={wrap}
      className={cnm(
        'relative z-0 flex flex-col items-center text-center',
        className,
      )}
    >
      <Heading
        ref={title}
        id={id}
        className="h-section max-w-[1100px] origin-center will-change-transform"
      >
        {before}{' '}
        <DecoyMark
          animate="loop"
          className="inline-block h-[0.8em] w-auto align-[-0.02em] text-lagoon"
        />{' '}
        {after}
      </Heading>
      <Link
        to={pill.to}
        className="mt-8 inline-flex items-center rounded-full bg-white px-5 py-2.5 text-xl leading-7 font-normal text-abyss transition-[transform,background-color] duration-[400ms] ease-spring hover:scale-105 hover:bg-sky motion-reduce:transition-none sm:mt-12"
      >
        {pill.label}
      </Link>
    </div>
  )
}
