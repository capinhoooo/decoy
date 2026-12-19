import { config } from '@/config'

const ACCOUNT = /^G[A-Z2-7]{55}$/
const CONTRACT = /^C[A-Z2-7]{55}$/
const HEX64 = /^[0-9a-f]{64}$/i

export const isContractId = (v: string) => CONTRACT.test(v)
export const isHash = (v: string) => HEX64.test(v)

/** Returns null unless the value is a well-formed strkey or 64-hex hash. */
export function txUrl(hash: string): string | null {
  return HEX64.test(hash) ? `${config.explorer}/tx/${hash}` : null
}

export function addressUrl(addr: string): string | null {
  if (CONTRACT.test(addr)) return `${config.explorer}/contract/${addr}`
  if (ACCOUNT.test(addr)) return `${config.explorer}/account/${addr}`
  return null
}

export const shorten = (v: string, head = 6, tail = 6) =>
  v.length <= head + tail + 1 ? v : `${v.slice(0, head)}…${v.slice(-tail)}`
