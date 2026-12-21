import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import { cnm } from '@/utils/style'

interface DecoyMarkProps {
  className?: string
  /** loop: gentle idle loop in view. hover: plays once while the nearest [data-mark-host] is hovered. */
  animate?: 'loop' | 'hover' | false
}

function buildTimeline(root: SVGSVGElement) {
  const dome = root.querySelector('[data-part=dome]')
  const dot = root.querySelector('[data-part=dot]')
  // Only the dot travels and the dome fades; no path is ever scaled or skewed.
  return gsap
    .timeline({ paused: true, repeat: -1, repeatDelay: 1.2 })
    .to(dot, { x: -22, duration: 0.7, ease: 'power2.inOut' })
    .to(dot, { x: 22, duration: 0.9, ease: 'power2.inOut' })
    .to(dome, { opacity: 0.55, duration: 0.25, ease: 'sine.inOut' }, '<0.3')
    .to(dome, { opacity: 1, duration: 0.5, ease: 'sine.inOut' }, '>')
    .to(dot, { x: 0, duration: 0.7, ease: 'power2.inOut' }, '<')
}

export default function DecoyMark({
  className,
  animate = false,
}: DecoyMarkProps) {
  const ref = useRef<SVGSVGElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || !animate) return
    const mm = gsap.matchMedia()
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const tl = buildTimeline(el)
      if (animate === 'loop') {
        const io = new IntersectionObserver(([e]) =>
          e.isIntersecting ? tl.play() : tl.pause(),
        )
        io.observe(el)
        return () => {
          io.disconnect()
          tl.kill()
        }
      }
      const host = el.closest('[data-mark-host]')
      if (!host) return () => tl.kill()
      tl.repeat(0)
      const play = () => tl.restart()
      host.addEventListener('pointerenter', play)
      return () => {
        host.removeEventListener('pointerenter', play)
        tl.kill()
      }
    })
    return () => mm.revert()
  }, [animate])

  return (
    <svg
      ref={ref}
      viewBox="0 0 76 44"
      fill="none"
      aria-hidden="true"
      className={cnm('overflow-visible', className)}
    >
      <path
        data-part="dome"
        d="M14 44V38A24 24 0 0 1 62 38V44"
        stroke="currentColor"
        strokeWidth="7"
      />
      <path
        data-part="wire-l"
        d="M0 29H28.5"
        stroke="currentColor"
        strokeWidth="5"
      />
      <path
        data-part="wire-r"
        d="M47.5 29H76"
        stroke="currentColor"
        strokeWidth="5"
      />
      <circle data-part="dot" cx="38" cy="29" r="6.5" fill="currentColor" />
    </svg>
  )
}
