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

/** One action at a time: simulate, optionally confirm, sign in the wallet, send, poll, refresh queries. */
export function useContractAction({
  requireConfirm = false,
  onSuccess,
}: Options = {}) {
  const wallet = useWalletApi()
  const errors = useErrorMap()
  const qc = useQueryClient()
  const [state, setState] = useState<ActionState>(idle)
  const pending = useRef<{
    xdr: string
    address: string
    label: string
  } | null>(null)

  const fail = useCallback(
    (label: string, raw: string, needsFunds = false) => {
      const d = decodeError(raw, errors)
      setState({
        phase: 'error',
        label,
        message: d.message,
        code: d.code,
        needsFunds,
      })
    },
    [errors],
  )

  const finish = useCallback(
    async (xdr: string, address: string, label: string) => {
      try {
        setState({ phase: 'signing', label })
        const signed = await wallet.sign(xdr, address)
        setState({ phase: 'sending', label })
        const { sendSigned } = await import('@/lib/tx')
        const sent = await sendSigned(signed)
        if (sent.status === 'FAILED') {
          setState({
            phase: 'error',
            label,
            hash: sent.hash,
            message:
              'The transaction was included but failed. Open it in the explorer for details.',
          })
          return
        }
        setState({ phase: 'success', label, hash: sent.hash })
        onSuccess?.(sent.hash, sent.ledger)
        await qc.invalidateQueries()
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Signing failed'
        setState({ phase: 'error', label, message: `Not sent: ${msg}` })
      }
    },
    [wallet, qc, onSuccess],
  )

  const run = useCallback(
    async (label: string, spec: CallSpec) => {
      const address = wallet.address
      if (!address || wallet.status !== 'ready' || wallet.wrongNetwork) return
      pending.current = null
      setState({ phase: 'preparing', label })
      try {
        const { prepareCall } = await import('@/lib/tx')
        const prep = await prepareCall(address, spec)
        if (!prep.ok) {
          if (prep.reason === 'no-account') {
            setState({
              phase: 'error',
              label,
              needsFunds: true,
              message:
                'This account does not exist on testnet yet. Fund it with friendbot first.',
            })
          } else {
            fail(label, prep.error)
          }
          return
        }
        if (requireConfirm) {
          pending.current = { xdr: prep.xdr, address, label }
          setState({
            phase: 'simulated',
            label,
            preview:
              prep.result === undefined
                ? 'no return value'
                : String(prep.result),
          })
          return
        }
        await finish(prep.xdr, address, label)
      } catch (e) {
        fail(label, e instanceof Error ? e.message : 'Simulation failed')
      }
    },
    [wallet, requireConfirm, fail, finish],
  )

  const confirm = useCallback(async () => {
    const p = pending.current
    if (!p) return
    pending.current = null
    await finish(p.xdr, p.address, p.label)
  }, [finish])

  const reset = useCallback(() => {
    pending.current = null
    setState(idle)
  }, [])

  return {
    state,
    run,
    confirm,
    reset,
    busy: ['preparing', 'signing', 'sending'].includes(state.phase),
  }
}
