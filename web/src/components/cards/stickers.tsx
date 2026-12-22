import { cnm } from '@/utils/style'

export function Star4({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path d="M12 0C13 8 16 11 24 12C16 13 13 16 12 24C11 16 8 13 0 12C8 11 11 8 12 0Z" />
    </svg>
  )
}

export function Bolt({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="currentColor"
    >
      <path d="M14 0L2 14H10L8 24L22 8H13L14 0Z" />
    </svg>
  )
}

export function CheckGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12.5L10 17.5L19 7" />
    </svg>
  )
}

export function Dot({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cnm('inline-block size-2 rounded-full bg-current', className)}
    />
  )
}

/** Notched ticket. tone frozen is lagoon, paid is sky, muted is a quiet mist. */
export function Ticket({
  label,
  tone,
  className,
  style,
  ...rest
}: {
  label: string
  tone: 'frozen' | 'paid' | 'muted'
  className?: string
  style?: React.CSSProperties
} & React.HTMLAttributes<HTMLDivElement>) {
  const fill =
    tone === 'frozen' ? '#4DB6D6' : tone === 'paid' ? '#A9E4F7' : '#C9D9E0'
  const ink = tone === 'frozen' ? '#0B2A3D' : '#0B2A3D'
  return (
    <div
      aria-hidden="true"
      className={cnm('absolute', className)}
      style={style}
      {...rest}
    >
      <svg viewBox="0 0 72 36" className="h-9 w-[72px]">
        <path
          d="M4 0H68a4 4 0 0 1 4 4v8a6 6 0 0 0 0 12v8a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4v-8a6 6 0 0 0 0-12V4a4 4 0 0 1 4-4Z"
          fill={fill}
        />
        <text
          x="36"
          y="23"
          textAnchor="middle"
          fontSize="14"
          fontWeight="600"
          fill={ink}
          fontFamily="Manrope Variable, sans-serif"
        >
          {label}
        </text>
      </svg>
    </div>
  )
}

export function Pill({
  children,
  icon,
  className,
  frost,
  ...rest
}: {
  children: React.ReactNode
  icon?: React.ReactNode
  className?: string
  /** Adds an icy layer that the story fades in. */
  frost?: boolean
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cnm(
        'absolute flex items-center gap-2 rounded-full bg-white px-3.5 py-2 text-sm leading-5 font-semibold whitespace-nowrap text-abyss shadow-[0_2px_8px_rgba(11,42,61,0.18)]',
        className,
      )}
      {...rest}
    >
      {frost && (
        <span
          data-frost
          aria-hidden="true"
          className="absolute inset-0 rounded-full bg-sky/55 opacity-0 ring-2 ring-sky"
        />
      )}
      {icon && <span className="relative">{icon}</span>}
      <span className="relative">{children}</span>
    </div>
  )
}
