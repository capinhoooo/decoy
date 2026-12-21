import { useEffect, useState } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { Github, Menu, X } from 'lucide-react'
import DecoyMark from '@/components/DecoyMark'
import { LinkButton } from '@/components/ui/Button'
import { config } from '@/config'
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

