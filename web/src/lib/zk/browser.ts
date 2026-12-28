// Small browser helpers: file download and the recipient's balance from Horizon.
import { StrKey } from '@stellar/stellar-sdk'
import { z } from 'zod'
import { config } from '@/config'

export function download(name: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

export const isRecipient = (v: string) =>
  StrKey.isValidEd25519PublicKey(v) || StrKey.isValidContract(v)

const account = z.object({
  balances: z.array(z.object({ asset_type: z.string(), balance: z.string() })),
})

/** Native balance of a G account: a decimal string, 'none' if it does not exist, null if unknown. */
export async function nativeBalance(
  address: string,
): Promise<string | 'none' | null> {
  if (!StrKey.isValidEd25519PublicKey(address)) return null
  try {
    const res = await fetch(`${config.horizon}/accounts/${address}`, {
      signal: AbortSignal.timeout(9_000),
      credentials: 'omit',
    })
    if (res.status === 404) return 'none'
    if (!res.ok) return null
    const a = account.parse(await res.json())
    return a.balances.find((b) => b.asset_type === 'native')?.balance ?? '0'
  } catch {
    return null
  }
}
