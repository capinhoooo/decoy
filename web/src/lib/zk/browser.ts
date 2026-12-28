// Small browser helpers: file download and the recipient's balance from Soroban RPC.
import { Keypair, StrKey, xdr } from '@stellar/stellar-sdk'
import { server } from '@/lib/rpc'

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

/**
 * Native balance of a G account: a decimal string, 'none' if it does not exist, null if unknown.
 * Read from Soroban RPC, which the rest of the site uses, so a Horizon outage cannot hide it.
 */
export async function nativeBalance(
  address: string,
): Promise<string | 'none' | null> {
  if (!StrKey.isValidEd25519PublicKey(address)) return null
  try {
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({
        accountId: Keypair.fromPublicKey(address).xdrAccountId(),
      }),
    )
    const res = await server.getLedgerEntries(key)
    const entry = res.entries.at(0)
    if (!entry) return 'none'
    if (!('account' in entry.val)) return null
    const stroops = BigInt(entry.val.account.balance.toString())
    return formatStroops(stroops)
  } catch {
    return null
  }
}

/** 1000000000 stroops -> "100.0000000". */
export function formatStroops(stroops: bigint): string {
  const whole = stroops / 10_000_000n
  const frac = (stroops % 10_000_000n).toString().padStart(7, '0')
  return `${whole}.${frac}`
}
