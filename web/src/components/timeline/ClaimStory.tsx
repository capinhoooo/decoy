import { useEffect, useRef } from 'react'
import { gsap } from 'gsap'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import { AddressLink, TxLink } from '@/components/ui/AddressLink'
import { CheckGlyph } from '@/components/cards/stickers'
import { formatUnits } from '@/lib/amount'
import { shorten } from '@/lib/explorer'

gsap.registerPlugin(ScrollTrigger)

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const BAR_MAX = 176

interface StoryProps {
  txHash: string
  ledger: number | undefined
  hunter: string
  bounty: string
  before: Array<string>
  after: Array<string>
  versions: Array<number>
}

/** Sticky panel on lagoon. Scroll scrubs it through three states, one per text on the right. */
export default function ClaimStory({
  txHash,
  ledger,
  hunter,
  bounty,
  before,
  after,
  versions,
}: StoryProps) {
  const root = useRef<HTMLDivElement>(null)
  const whole = before.slice(0, 2).map((v) => Number(v) / 1e7)
  const max = Math.max(...whole, 1)

  useEffect(() => {
    const el = root.current
    if (!el) return
    const mm = gsap.matchMedia()
    mm.add(
      '(min-width: 1024px) and (prefers-reduced-motion: no-preference)',
      () => {
        const drain = { p: 1 }
        const vals = gsap.utils.toArray<HTMLElement>('[data-val]', el)
        const targets = vals.map((v) => Number(v.dataset.n))
        const paint = () => {
          vals.forEach((v, i) => {
            v.textContent = fmt(targets[i] * drain.p)
          })
          gsap.set('[data-bar]', { scaleY: Math.max(drain.p, 0.001) })
        }
        const tl = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: {
            trigger: el,
            start: 'top 55%',
            end: 'bottom 70%',
            scrub: 0.4,
          },
        })
        tl.set('[data-s1],[data-s2]', { opacity: 0, y: 24 })
          .to(drain, { p: 0, duration: 0.7, onUpdate: paint }, 0.1)
          .to('[data-s0]', { opacity: 0, y: -24, duration: 0.2 }, 0.9)
          .to('[data-s1]', { opacity: 1, y: 0, duration: 0.2 }, 1)
          .fromTo(
            '[data-coin]',
            { scale: 0.6 },
            { scale: 1, duration: 0.4, ease: 'back.out(2)' },
            1,
          )
          .to('[data-s1]', { opacity: 0, y: -24, duration: 0.2 }, 1.8)
          .to('[data-s2]', { opacity: 1, y: 0, duration: 0.2 }, 2)
          .fromTo(
            '[data-ice]',
            { scale: 0.4, opacity: 0 },
            { scale: 1, opacity: 1, duration: 0.4, stagger: 0.1 },
            2,
          )
        return () => {
          gsap.set('[data-bar]', { clearProps: 'transform' })
        }
      },
    )
    mm.add('(min-width: 1024px) and (prefers-reduced-motion: reduce)', () => {
      gsap.set('[data-s0],[data-s1]', { opacity: 0 })
      gsap.set('[data-s2]', { opacity: 1 })
    })
    return () => mm.revert()
  }, [])

  const reserves = (r: Array<string>) =>
    `${formatUnits(r[0] ?? '0')} / ${formatUnits(r[1] ?? '0')}`
  const texts = [
    {
      title: 'The exploit ran',
      body: `Decoy reserves went from ${reserves(before)} to ${reserves(after)}. Production did not move, so the claim passed the greedy check.`,
    },
    {
      title: 'The bounty paid',
      body: `${formatUnits(bounty)} XLM went to the hunter in the same transaction.`,
    },
    {
      title: 'Every pool froze',
      body: `The tag now points at the frozen build and pool versions read ${[...new Set(versions)].join(', ')}. Swap and deposit refuse, withdraw stays open.`,
    },
  ]

  return (
    <section
      aria-labelledby="story-title"
      className="mb-24 rounded-3xl bg-lagoon p-5 text-abyss sm:p-10"
    >
      <h2 id="story-title" className="sr-only">
        The claim transaction, step by step
      </h2>
      <div ref={root} className="grid gap-8 lg:grid-cols-2">
        <div className="hidden lg:block">
          <div className="sticky top-28 h-[520px] overflow-hidden rounded-[32px] bg-white p-7 text-deep shadow-[0_20px_50px_rgba(11,42,61,0.25)]">
            <div className="flex items-center justify-between text-sm">
              <span className="font-semibold text-abyss">
                Claim transaction
              </span>
              <span>ledger {ledger?.toLocaleString('en-US')}</span>
            </div>
            <p className="mt-2 text-sm">
              <TxLink hash={txHash} />
            </p>

            <div data-s0 className="absolute inset-x-7 top-28 bottom-7">
              <p className="mb-6 text-sm">Decoy reserves, pool 0</p>
              <div
                className="flex items-end gap-10"
                style={{ height: BAR_MAX + 32 }}
              >
                {whole.slice(0, 2).map((v, i) => (
                  <div
                    key={i}
                    className="flex flex-1 flex-col items-center gap-2"
                  >
                    <div
                      className="flex w-full items-end"
                      style={{ height: BAR_MAX }}
                    >
                      <div
                        data-bar
                        className="w-full origin-bottom rounded-2xl bg-lagoon"
                        style={{ height: Math.max((v / max) * BAR_MAX, 8) }}
                      />
                    </div>
                    <span className="font-mono text-sm">
                      <span data-val data-n={v}>
                        {fmt(v)}
                      </span>{' '}
                      XLM
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-6 text-sm">
                after: <span className="font-mono">{reserves(after)}</span>
              </p>
            </div>

            <div
              data-s1
              className="absolute inset-x-7 top-28 bottom-7 flex flex-col items-center justify-center text-center opacity-0"
            >
              <span
                data-coin
                className="flex size-16 items-center justify-center rounded-full bg-tide text-white"
              >
                <CheckGlyph className="size-8" />
              </span>
              <p className="mt-4 text-[64px] leading-none font-medium tracking-[-0.04em] text-abyss">
                +{formatUnits(bounty)}
              </p>
              <p className="text-xl text-abyss">XLM</p>
              <p className="mt-3 text-sm">
                to <AddressLink value={hunter} />
              </p>
            </div>

            <div
              data-s2
              className="absolute inset-x-7 top-28 bottom-7 flex flex-col items-center justify-center gap-6 opacity-0"
            >
              <div className="flex gap-4">
                {versions.map((v, i) => (
                  <span
                    key={i}
                    data-ice
                    className="flex size-24 flex-col items-center justify-center rounded-3xl bg-sky text-abyss ring-4 ring-white"
                  >
                    <span className="text-sm">Pool {i}</span>
                    <span className="text-2xl font-medium">v{v}</span>
                    <span className="text-xs">frozen</span>
                  </span>
                ))}
              </div>
              <p className="text-center text-sm">
                Swap and deposit refuse. LP withdraw stays open.
              </p>
            </div>
          </div>
        </div>

        <ol className="flex flex-col gap-6 lg:gap-0">
          {texts.map((t, i) => (
            <li
              key={t.title}
              className="rounded-3xl bg-white/70 p-6 lg:flex lg:min-h-[70vh] lg:items-center lg:bg-transparent lg:p-0"
            >
              <div>
                <p className="mb-3 text-sm font-semibold">Step {i + 1}</p>
                <h3 className="text-3xl leading-9 tracking-[-0.03em] text-abyss sm:text-5xl sm:leading-[1.05]">
                  {t.title}
                </h3>
                <p className="mt-4 max-w-md text-lg leading-7 text-abyss/85">
                  {t.body}
                </p>
                {i === 0 && (
                  <p className="mt-3 text-sm lg:hidden">
                    <TxLink hash={txHash} /> by {shorten(hunter)}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
