import { useEffect } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { ScrollTrigger } from 'gsap/ScrollTrigger'
import Hero from '@/components/home/Hero'
import SectionHeading from '@/components/home/SectionHeading'
import CardRow from '@/components/home/CardRow'
import {
  useClaimFlow,
  useHunterKit,
  useSafeguards,
} from '@/components/cards/home'
import ProofStrip from '@/components/home/ProofStrip'
import HomeTeaser from '@/components/zk/HomeTeaser'
import CtaSection from '@/components/home/CtaSection'
import { useBackgroundScrub } from '@/components/home/useBackgroundScrub'

export const Route = createFileRoute('/')({ component: HomePage })

function HomePage() {
  const claimFlow = useClaimFlow()
  const hunterKit = useHunterKit()
  const safeguards = useSafeguards()
  useBackgroundScrub('#patched', '#cta')

  useEffect(() => {
    // Heights shift once the font and queries settle.
    void document.fonts.ready.then(() => ScrollTrigger.refresh())
  }, [])

  return (
    <>
      <Hero />

      <section
        aria-labelledby="how-title"
        className="mx-auto max-w-[1440px] px-5 py-16 sm:px-12 sm:py-24"
      >
        <SectionHeading
          id="how-title"
          before="One exploit,"
          after="whole fleet frozen"
          pill={{ label: 'How it works', to: '/timeline' }}
        />
        <CardRow label="The claim flow" cards={claimFlow} />
      </section>

      <section
        aria-labelledby="built-title"
        className="mx-auto max-w-[1440px] px-5 py-16 sm:px-12 sm:py-24"
      >
        <SectionHeading
          id="built-title"
          before="Built for"
          after="whitehats and agents"
          pill={{ label: 'Hunter guide', to: '/hunt' }}
        />
        <CardRow label="The hunter kit" cards={hunterKit} />
      </section>

      <section
        id="patched"
        aria-labelledby="patched-title"
        className="mx-auto max-w-[1440px] px-5 py-16 sm:px-12 sm:py-24"
      >
        <SectionHeading
          id="patched-title"
          before="Patched by"
          after="the Registry"
          pill={{ label: 'Read the proofs', to: '/proofs' }}
        />
        <CardRow label="The safeguards" cards={safeguards} />
      </section>

      <HomeTeaser />
      <ProofStrip />
      <CtaSection />
    </>
  )
}
