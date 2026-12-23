import { useEffect } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'

gsap.registerPlugin(ScrollTrigger)

const vars = ['--page-bg', '--page-fg', '--page-head'] as const
const palette = {
  mist: {
    '--page-bg': '#E6F8FF',
    '--page-fg': '#104E6F',
    '--page-head': '#0B2A3D',
  },
  deep: {
    '--page-bg': '#104E6F',
    '--page-fg': '#E6F8FF',
    '--page-head': '#E6F8FF',
  },
  lagoon: {
    '--page-bg': '#4DB6D6',
    '--page-fg': '#0B2A3D',
    '--page-head': '#0B2A3D',
  },
}

/** Scrubs the page colors: mist, deep at `dark`, lagoon at `cta`. */
export function useBackgroundScrub(dark: string, cta: string) {
  useEffect(() => {
    const root = document.documentElement
    const darkEl = document.querySelector(dark)
    const ctaEl = document.querySelector(cta)
    if (!darkEl || !ctaEl) return
    const mm = gsap.matchMedia()
    // Background is scrubbed; text flips where bg luminance crosses over (about 70%).
    const scrub = (
      el: Element,
      to: keyof typeof palette,
      from: keyof typeof palette,
    ) => {
      const trigger = { trigger: el, start: 'top 75%', end: 'top 45%' }
      gsap.fromTo(
        root,
        { '--page-bg': palette[from]['--page-bg'] },
        {
          '--page-bg': palette[to]['--page-bg'],
          ease: 'none',
          immediateRender: false,
          scrollTrigger: { ...trigger, scrub: true },
        },
      )
      ScrollTrigger.create({
        ...trigger,
        onUpdate: (self) => {
          const next = self.progress >= 0.7 ? palette[to] : palette[from]
          root.style.setProperty('--page-fg', next['--page-fg'])
          root.style.setProperty('--page-head', next['--page-head'])
        },
      })
    }
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      scrub(darkEl, 'deep', 'mist')
      scrub(ctaEl, 'lagoon', 'deep')
    })
    mm.add('(prefers-reduced-motion: reduce)', () => {
      const snap = (
        el: Element,
        to: keyof typeof palette,
        back: keyof typeof palette,
      ) =>
        ScrollTrigger.create({
          trigger: el,
          start: 'top 50%',
          onEnter: () => gsap.set(root, palette[to]),
          onLeaveBack: () => gsap.set(root, palette[back]),
        })
      snap(darkEl, 'deep', 'mist')
      snap(ctaEl, 'lagoon', 'deep')
    })
    return () => {
      mm.revert()
      gsap.set(root, { clearProps: vars.join(',') })
    }
  }, [dark, cta])
}
