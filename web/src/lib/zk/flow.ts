// Stepper state for the browser claim, kept in sessionStorage so a reload resumes it.
import { z } from 'zod'

const hex64 = z.string().regex(/^[0-9a-f]{64}$/)
const tx = hex64.nullable()
const strkey = z.string().regex(/^[GC][A-Z2-7]{55}$/)

const schema = z.object({
  v: z.literal(1),
  exploit: z
    .object({
      origin: z.enum(['upload', 'fresh']),
      name: z.string().max(120),
      size: z.number().int().positive(),
      wasmHash: hex64,
      /** Base64 of the Wasm; null when it was too large to keep, so it must be attached again. */
      wasmB64: z.string().nullable(),
    })
    .optional(),
  note: z.object({ nullifier: hex64, secret: hex64, leaf: hex64 }).optional(),
  commit: z
    .object({ txHash: hex64, ledger: z.number().int().nullable() })
    .optional(),
  announce: z.object({ txHash: tx, exploit: strkey }).optional(),
  upload: z.object({ txHash: tx }).optional(),
  deploy: z.object({ txHash: tx }).optional(),
  fund: z.object({ txHashes: z.array(hex64) }).optional(),
  recipient: z
    .object({
      address: strkey,
      /** Secret seed of an account generated here; null for a pasted address. */
      secret: z
        .string()
        .regex(/^S[A-Z2-7]{55}$/)
        .nullable(),
      existedBefore: z.boolean().nullable(),
    })
    .optional(),
  proof: z
    .object({
      proofB64: z.string(),
      publicInputs: z.string().regex(/^[0-9a-f]{384}$/),
      nullifierHash: hex64,
      root: hex64,
      anonymitySet: z.number().int().positive(),
      proveMs: z.number().int().nonnegative(),
    })
    .optional(),
  claim: z
    .object({ txHash: hex64, ledger: z.number().int().nullable() })
    .optional(),
})

export type FlowState = z.infer<typeof schema>
export type StepId =
  | 'exploit'
  | 'note'
  | 'commit'
  | 'announce'
  | 'upload'
  | 'deploy'
  | 'fund'
  | 'recipient'
  | 'prove'
  | 'claim'

export const STEPS: ReadonlyArray<{ id: StepId; title: string }> = [
  { id: 'exploit', title: 'Exploit' },
  { id: 'note', title: 'Note' },
  { id: 'commit', title: 'Commit' },
  { id: 'announce', title: 'Announce' },
  { id: 'upload', title: 'Upload' },
  { id: 'deploy', title: 'Deploy' },
  { id: 'fund', title: 'Fund' },
  { id: 'recipient', title: 'Recipient' },
  { id: 'prove', title: 'Prove' },
  { id: 'claim', title: 'Claim' },
]

export const initialFlow: FlowState = { v: 1 }

export const stepDone = (s: FlowState, id: StepId): boolean =>
  id === 'prove' ? Boolean(s.proof) : Boolean(s[id])

/** The first step that is not done, or null once the claim landed. */
export const currentStep = (s: FlowState): StepId | null =>
  STEPS.find((st) => !stepDone(s, st.id))?.id ?? null

/** Everything before `id` is done. */
export const unlocked = (s: FlowState, id: StepId): boolean =>
  STEPS.slice(
    0,
    STEPS.findIndex((st) => st.id === id),
  ).every((st) => stepDone(s, st.id))

/** Changing the exploit or note invalidates everything built on it. */
export function reduceFlow(
  s: FlowState,
  patch: Partial<Omit<FlowState, 'v'>>,
): FlowState {
  if ('exploit' in patch) return { v: 1, ...patch }
  if ('note' in patch) return { v: 1, exploit: s.exploit, ...patch }
  return { ...s, ...patch }
}

export const STORAGE_KEY = 'decoy:zk-claim:v1'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function loadFlow(store: Store | undefined): FlowState {
  if (!store) return initialFlow
  try {
    const raw = store.getItem(STORAGE_KEY)
    if (!raw) return initialFlow
    const parsed = schema.safeParse(JSON.parse(raw))
    if (parsed.success) return parsed.data
  } catch {
    // Unreadable or blocked storage starts a fresh flow.
  }
  return initialFlow
}

/** False when the browser refused (quota, private mode): the flow still works until reload. */
export function saveFlow(store: Store | undefined, s: FlowState): boolean {
  if (!store) return false
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(s))
    return true
  } catch {
    return false
  }
}

export const clearFlow = (store: Store | undefined) =>
  store?.removeItem(STORAGE_KEY)
