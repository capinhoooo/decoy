import { Link } from '@tanstack/react-router'
import DecoyMark from '@/components/DecoyMark'
import { LinkButton } from '@/components/ui/Button'
import { Wordmark } from '@/components/SiteHeader'
import { config } from '@/config'
import { addressUrl } from '@/lib/explorer'
import { staticProofs } from '@/lib/proofs'

interface Col {
  title: string
  items: Array<{ label: string; to?: string; href?: string }>
}

export default function SiteFooter() {
  const doc = (file: string) =>
    config.repoUrl ? `${config.repoUrl}/blob/main/${file}` : undefined
  const docs: Col['items'] = [
    { label: 'README', href: doc('README.md') },
    { label: 'Proofs', href: doc('proofs/testnet.json') },
    { label: 'GitHub', href: config.repoUrl || undefined },
  ].filter((i): i is { label: string; href: string } => Boolean(i.href))

  const cols: Array<Col> = [
    {
      title: 'Product',
      items: config.nav.map((n) => ({ label: n.label, to: n.to })),
    },
    ...(docs.length ? [{ title: 'Docs', items: docs }] : []),
    {
      title: 'Network',
      items: [
        { label: 'Stellar testnet' },
        {
          label: 'Tripwire on stellar.expert',
          href: addressUrl(staticProofs.contracts.tripwire) ?? undefined,
        },
        { label: 'Not audited' },
      ],
    },
  ]

  return (
    <footer className="mx-auto max-w-[1440px] px-5 pt-16 pb-6 sm:px-12 sm:pt-24">
      <div className="rounded-3xl bg-white p-8 text-deep shadow-[0_0_4px_rgba(11,42,61,0.12)] sm:p-12">
        <div className="flex flex-col justify-between gap-10 lg:flex-row">
          <div className="max-w-xl">
            <p className="text-[44px] leading-[1.05] tracking-[-0.03em] text-abyss sm:text-[72px]">
              Hunt the{' '}
              <DecoyMark className="inline-block h-[0.7em] w-auto align-[-0.02em] text-lagoon" />{' '}
              decoy
            </p>
            <div className="mt-8">
              <LinkButton to="/hunt" variant="dark">
                Start hunting
              </LinkButton>
            </div>
          </div>
          <nav
            aria-label="Footer"
            className="grid grid-cols-2 gap-x-12 gap-y-8 sm:grid-cols-3"
          >
            {cols.map((c) => (
              <div key={c.title}>
                <h2 className="mb-3 text-sm font-semibold tracking-normal text-deep/70">
                  {c.title}
                </h2>
                <ul className="flex flex-col gap-2.5 text-base text-abyss">
                  {c.items.map((i) => (
                    <li key={i.label}>
                      {i.to ? (
                        <Link to={i.to} className="hover:underline">
                          {i.label}
                        </Link>
                      ) : i.href ? (
                        <a
                          href={i.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:underline"
                        >
                          {i.label}
                        </a>
                      ) : (
                        <span className="text-deep">{i.label}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>
        <div className="mt-12 flex flex-col justify-between gap-4 border-t border-abyss/10 pt-6 text-sm sm:flex-row sm:items-center">
          <Wordmark className="text-abyss" />
          <p>
            Testnet only. Not audited. &copy; {new Date().getFullYear()} Decoy
          </p>
        </div>
      </div>
    </footer>
  )
}
