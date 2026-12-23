import { useLayoutEffect, useRef } from 'react'
import { Link } from '@tanstack/react-router'
import { gsap } from 'gsap'
import { StatusDot } from '@/components/ui/Status'
import { buttonClass } from '@/components/ui/Button'
import { useStatus } from '@/hooks/queries'
import HeroReel from '@/components/home/HeroReel'

export default function Hero() {
  const root = useRef<HTMLDivElement>(null)
  const { data } = useStatus()
  const state = data?.data.status.state ?? 'unknown'
  const label =
    state === 'armed' ? 'Armed' : state === 'frozen' ? 'Frozen' : null

  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const mm = gsap.matchMedia()
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      gsap.from(el.querySelectorAll('[data-in]'), {
        y: 28,
        opacity: 0,
        duration: 0.9,
        ease: 'power3.out',
        stagger: 0.09,
        delay: 0.1,
      })
    })
    return () => mm.revert()
  }, [])

  return (
    <section
      data-dark
      aria-labelledby="hero-title"
      className="relative mx-5 mt-[88px] h-[calc(100svh-171px)] max-h-[800px] min-h-[600px] overflow-hidden rounded-3xl bg-abyss sm:mx-12 sm:mt-[120px]"
    >
      <HeroReel />

      <div
        ref={root}
        className="relative z-10 flex h-full flex-col items-center justify-center px-6 text-center text-mist"
      >
        <p
          data-in
          className="text-lg leading-7 tracking-[-0.025em] text-mist/85 sm:text-2xl sm:leading-8"
        >
          Live on Stellar testnet
        </p>
        <h1
          id="hero-title"
          data-in
          className="h-display mt-5 max-w-[726px] text-white sm:mt-6"
        >
          The hack is the off switch.
        </h1>
        <p
          data-in
          className="mt-5 max-w-[560px] text-base leading-6 text-mist/90 sm:mt-6 sm:text-lg sm:leading-7"
        >
          One exploit run on the decoy pays the hunter and freezes the whole
          fleet, in the same transaction.
        </p>
        <div data-in className="mt-8 sm:mt-10">
          <Link
            to="/fleet"
            className={buttonClass({
              variant: 'light',
              size: 'lg',
              className: 'gap-3 text-lg sm:text-xl',
            })}
          >
            <StatusDot
              state={state}
              className={
                state === 'armed'
                  ? 'text-lagoon'
                  : state === 'frozen'
                    ? 'text-[#d64545]'
                    : 'text-deep/40'
              }
            />
            See the live fleet
            {label && (
              <span className="rounded-full bg-white px-3 py-1 text-sm leading-5">
                {label}
              </span>
            )}
          </Link>
        </div>
      </div>
    </section>
  )
}
