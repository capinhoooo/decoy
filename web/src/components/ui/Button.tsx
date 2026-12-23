import { Link } from '@tanstack/react-router'
import type { LinkProps } from '@tanstack/react-router'
import { cnm } from '@/utils/style'

type Variant = 'primary' | 'light' | 'white' | 'dark' | 'ghost' | 'danger'

const base =
  'inline-flex items-center justify-center gap-3 rounded-full whitespace-nowrap font-medium ' +
  'transition-[transform,background-color,color] duration-[400ms] ease-spring ' +
  'enabled:hover:scale-[1.03] enabled:active:scale-[0.98] ' +
  'disabled:cursor-not-allowed disabled:bg-abyss/10 disabled:text-deep/60 disabled:ring-0 ' +
  'motion-reduce:transition-none motion-reduce:enabled:hover:scale-100'

const variants: Record<Variant, string> = {
  primary: 'bg-sky text-abyss enabled:hover:bg-lagoon',
  light: 'bg-mist text-abyss enabled:hover:bg-sky',
  white: 'bg-white text-abyss enabled:hover:bg-sky',
  dark: 'bg-abyss text-mist enabled:hover:bg-deep',
  danger: 'bg-[#c23a3a] text-white enabled:hover:bg-[#a82f2f]',
  ghost:
    'bg-transparent text-current ring-1 ring-current/30 enabled:hover:bg-white/10',
}

const sizes = {
  md: 'h-[52px] px-8 text-base',
  lg: 'min-h-[72px] px-8 text-xl',
  sm: 'h-10 px-5 text-sm',
}

interface Shared {
  variant?: Variant
  size?: keyof typeof sizes
  className?: string
}

export const buttonClass = ({
  variant = 'primary',
  size = 'md',
  className,
}: Shared) => cnm(base, variants[variant], sizes[size], className)

export function LinkButton({
  variant,
  size,
  className,
  ...props
}: Shared & LinkProps & { children: React.ReactNode }) {
  return (
    <Link {...props} className={buttonClass({ variant, size, className })} />
  )
}

export function Button({
  variant,
  size,
  className,
  type = 'button',
  ...props
}: Shared & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      aria-disabled={props.disabled || undefined}
      {...props}
      className={buttonClass({ variant, size, className })}
    />
  )
}

export function ExternalLink({
  href,
  children,
  className,
}: {
  href: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
    </a>
  )
}
