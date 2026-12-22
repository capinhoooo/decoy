import DecoyMark from '@/components/DecoyMark'
import { LinkButton } from '@/components/ui/Button'

export default function CtaSection() {
  return (
    <section
      id="cta"
      aria-labelledby="cta-title"
      className="mx-auto flex max-w-[1440px] flex-col items-center px-5 py-24 text-center sm:px-12 sm:py-40"
    >
      <h2 id="cta-title" className="h-section max-w-[634px]">
        Hunt the{' '}
        <DecoyMark
          animate="loop"
          className="inline-block h-[0.8em] w-auto align-[-0.02em] text-abyss"
        />{' '}
        decoy.
      </h2>
      <div className="mt-10 flex flex-col gap-3 sm:mt-12 sm:flex-row">
        <LinkButton to="/hunt" variant="dark" size="lg">
          Start hunting
        </LinkButton>
        <LinkButton to="/proofs" variant="white" size="lg">
          Read the proofs
        </LinkButton>
      </div>
    </section>
  )
}
