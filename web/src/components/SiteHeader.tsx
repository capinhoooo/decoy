import { useEffect, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { Github, Menu, X } from 'lucide-react'
import DecoyMark from '@/components/DecoyMark'
import { LinkButton } from '@/components/ui/Button'
import { config } from '@/config'
import { isRehearsal } from '@/lib/rpc'
import { cnm } from '@/utils/style'

export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      data-mark-host
      className={cnm('inline-flex items-center gap-2.5', className)}
    >
      <DecoyMark animate="hover" className="h-[22px] w-auto" />
      <span className="text-[28px] leading-none font-semibold tracking-[-0.04em]">
        decoy
      </span>
    </span>
  )
}

const iconButton =
  'inline-flex size-12 sm:size-14 items-center justify-center rounded-full bg-white text-abyss ' +
  'transition-[transform,background-color] duration-[400ms] ease-spring hover:scale-105 hover:bg-sky ' +
  'motion-reduce:transition-none motion-reduce:hover:scale-100'

export default function SiteHeader() {
  const [open, setOpen] = useState(false)
  const [onDark, setOnDark] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  useEffect(() => setOpen(false), [pathname])

  // On phones the header gets a page-coloured band once scrolled, so labels pass under it.
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // Light logo while a [data-dark] section sits under the header band (top 0 to 92 px).
  useEffect(() => {
    let io: IntersectionObserver | undefined
    const watch = () => {
      io?.disconnect()
      const hits = new Set<Element>()
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            if (e.isIntersecting) hits.add(e.target)
            else hits.delete(e.target)
          }
          setOnDark(hits.size > 0)
        },
        { rootMargin: `0px 0px ${92 - window.innerHeight}px 0px` },
      )
      document.querySelectorAll('[data-dark]').forEach((el) => io?.observe(el))
    }
    setOnDark(false)
    watch()
    window.addEventListener('resize', watch)
    return () => {
      io?.disconnect()
      window.removeEventListener('resize', watch)
    }
  }, [pathname])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  return (
    <header
      className={cnm(
        'pointer-events-none fixed inset-x-0 top-0 z-50 px-5 pt-4 pb-6 transition-colors duration-300 sm:px-12 sm:pt-6',
        scrolled && !onDark && 'max-sm:bg-(--page-bg) max-sm:pb-4',
      )}
    >
      <div className="relative mx-auto flex max-w-[1440px] items-center justify-between">
        <Link
          to="/"
          aria-label="Decoy home"
          className={cnm(
            'pointer-events-auto transition-colors duration-300 ease-spring motion-reduce:transition-none',
            onDark ? 'text-mist' : 'text-(--page-head)',
          )}
          data-mark-host
        >
          <Wordmark />
        </Link>
        {isRehearsal && (
          <span className="pointer-events-auto absolute top-full left-0 mt-2 rounded-full bg-abyss px-3 py-1 text-xs font-medium text-mist">
            Rehearsal fleet, not the one in the proofs
          </span>
        )}

        <nav
          aria-label="Primary"
          className="pointer-events-auto absolute left-1/2 hidden -translate-x-1/2 rounded-full bg-white p-2 lg:block"
        >
          <ul className="flex">
            {config.nav.map((item) => (
              <li key={item.to}>
                <Link
                  to={item.to}
                  className="block rounded-full px-6 py-3 text-base leading-5 font-medium text-abyss transition-colors duration-[400ms] ease-spring hover:bg-mist"
                  activeProps={{ className: 'bg-mist', 'aria-current': 'page' }}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="pointer-events-auto flex items-center gap-2">
          {config.repoUrl && (
            <a
              href={config.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Decoy on GitHub"
              className={cnm(iconButton, 'hidden sm:inline-flex')}
            >
              <Github size={24} aria-hidden="true" />
            </a>
          )}
          <LinkButton to="/hunt" className="hidden sm:inline-flex">
            Start hunting
          </LinkButton>
          <button
            type="button"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="mobile-menu"
            onClick={() => setOpen((v) => !v)}
            className={cnm(iconButton, 'lg:hidden')}
          >
            {open ? (
              <X size={22} aria-hidden="true" />
            ) : (
              <Menu size={22} aria-hidden="true" />
            )}
          </button>
        </div>

        {open && (
          <nav
            id="mobile-menu"
            aria-label="Mobile"
            className="pointer-events-auto absolute inset-x-0 top-[calc(100%+8px)] rounded-3xl bg-white p-3 shadow-[0_0_4px_rgba(11,42,61,0.15)] lg:hidden"
          >
            <ul className="flex flex-col">
              {config.nav.map((item) => (
                <li key={item.to}>
                  <Link
                    to={item.to}
                    className="block rounded-2xl px-5 py-4 text-lg font-medium text-abyss hover:bg-mist"
                    activeProps={{ className: 'bg-mist' }}
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
            <LinkButton to="/hunt" className="mt-2 w-full">
              Start hunting
            </LinkButton>
          </nav>
        )}
      </div>
    </header>
  )
}
