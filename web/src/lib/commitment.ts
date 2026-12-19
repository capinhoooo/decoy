export interface CommitmentInput {
  hunter: string
  exploit: string
  salt: string
}

export type CommitmentErrors = Partial<Record<keyof CommitmentInput, string>>

const SALT = /^[0-9a-fA-F]{64}$/

/** Same rules as GET /v1/commitment: strkey checksums via the SDK, 64 hex salt. */
export async function validateCommitment(
  v: CommitmentInput,
): Promise<CommitmentErrors> {
  const { StrKey } = await import('@stellar/stellar-sdk')
  const errors: CommitmentErrors = {}
  const hunter = v.hunter.trim()
  const exploit = v.exploit.trim()
  if (
    !StrKey.isValidEd25519PublicKey(hunter) &&
    !StrKey.isValidContract(hunter)
  ) {
    errors.hunter = 'Enter a valid G... account or C... contract address.'
  }
  if (!StrKey.isValidContract(exploit))
    errors.exploit = 'Enter a valid C... contract address.'
  if (!SALT.test(v.salt.trim()))
    errors.salt = 'Salt must be exactly 64 hex characters.'
  return errors
}

export function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
