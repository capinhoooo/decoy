const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** Decimal string in base units to a grouped decimal. Uses BigInt only. */
export function formatUnits(
  value: string,
  decimals = 7,
  maxFraction = 4,
): string {
  let v: bigint
  try {
    v = BigInt(value)
  } catch {
    return value
  }
  const neg = v < 0n
  if (neg) v = -v
  const scale = 10n ** BigInt(decimals)
  const whole = v / scale
  const frac = (v % scale)
    .toString()
    .padStart(decimals, '0')
    .slice(0, maxFraction)
    .replace(/0+$/, '')
  return `${neg ? '-' : ''}${group(whole.toString())}${frac ? `.${frac}` : ''}`
}

/** num/den as a fixed-point decimal string. */
export function ratioDecimal(num: string, den: string, digits = 10): string {
  const d = BigInt(den)
  if (d === 0n) return 'n/a'
  const scaled = (BigInt(num) * 10n ** BigInt(digits)) / d
  const s = scaled.toString().padStart(digits + 1, '0')
  return `${s.slice(0, -digits)}.${s.slice(-digits)}`
}

/** True when a/b is at least c/d (all positive). */
export function ratioAtLeast(
  a: { num: string; den: string },
  c: { num: string; den: string },
) {
  return BigInt(a.num) * BigInt(c.den) >= BigInt(c.num) * BigInt(a.den)
}

export function formatAgo(unixSeconds: number, nowMs = Date.now()): string {
  const s = Math.max(0, Math.round(nowMs / 1000 - unixSeconds))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}
