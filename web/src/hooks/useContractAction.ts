import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { CallSpec } from '@/lib/tx'
import { useWalletApi } from '@/components/wallet/context'
import { useErrorMap } from '@/hooks/queries'
import { decodeError } from '@/lib/errors'

export type Phase =
  | 'idle'
  | 'preparing'
  | 'simulated'
  | 'signing'
  | 'sending'
  | 'success'
  | 'error'

export interface ActionState {
  phase: Phase
  label: string
  message?: string
  code?: number | null
  /** Simulated return value, shown before the user confirms. */
  preview?: string
  hash?: string
  needsFunds?: boolean
}

const idle: ActionState = { phase: 'idle', label: '' }

interface Options {
  /** Stop after simulation and wait for confirm() before asking the wallet to sign. */
  requireConfirm?: boolean
  onSuccess?: (hash: string, ledger: number) => void
}

