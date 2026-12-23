import { addressUrl, shorten, txUrl } from '@/lib/explorer'
import { cnm } from '@/utils/style'

const cls =
  'font-mono text-[0.9em] underline decoration-current/30 underline-offset-4 hover:decoration-current'

export function AddressLink({
  value,
  full,
  className,
}: {
  value: string
  full?: boolean
  className?: string
}) {
  const href = addressUrl(value)
  const label = full ? value : shorten(value)
  if (!href)
    return (
      <span className={cnm('font-mono text-[0.9em]', className)}>{label}</span>
    )
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cnm(cls, 'break-all', className)}
      title={value}
    >
      {label}
    </a>
  )
}

export function TxLink({
  hash,
  full,
  className,
}: {
  hash: string
  full?: boolean
  className?: string
}) {
  const href = txUrl(hash)
  const label = full ? hash : shorten(hash, 8, 8)
  if (!href)
    return (
      <span className={cnm('font-mono text-[0.9em]', className)}>{label}</span>
    )
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cnm(cls, 'break-all', className)}
      title={hash}
    >
      {label}
    </a>
  )
}

export function Hash({
  value,
  className,
}: {
  value: string
  className?: string
}) {
  return (
    <span
      className={cnm('font-mono text-[0.9em] break-all', className)}
      title={value}
    >
      {shorten(value, 8, 8)}
    </span>
  )
}
