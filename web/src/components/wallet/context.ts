import { createContext, useContext } from 'react'

export interface WalletApi {
  status: 'loading' | 'ready' | 'unavailable'
  address: string | undefined
  /** The kit must be on the testnet passphrase before anything is signed. */
  wrongNetwork: boolean
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  sign: (xdr: string, address: string) => Promise<string>
}

const noop = () => Promise.resolve()

export const loadingWallet: WalletApi = {
  status: 'loading',
  address: undefined,
  wrongNetwork: false,
  connect: noop,
  disconnect: noop,
  sign: () => Promise.reject(new Error('Wallet is not ready')),
}

export const unavailableWallet: WalletApi = {
  ...loadingWallet,
  status: 'unavailable',
}

export const WalletContext = createContext<WalletApi>(loadingWallet)

export const useWalletApi = () => useContext(WalletContext)
