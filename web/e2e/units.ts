/** Stroops to a grouped decimal, as the pages print amounts (up to 4 fraction digits). */
export function units(value: string, decimals = 7, maxFraction = 4): string {
  const v = BigInt(value)
  const scale = 10n ** BigInt(decimals)
  const whole = (v / scale).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const frac = (v % scale)
    .toString()
    .padStart(decimals, '0')
    .slice(0, maxFraction)
    .replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

export const versionLabel = (v: number | null) =>
  v === null
    ? 'unknown'
    : v === 1
      ? '1 (live)'
      : v === 2
        ? '2 (patched)'
        : v === 99
          ? '99 (frozen)'
          : String(v)
