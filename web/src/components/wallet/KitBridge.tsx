// Loaded lazily and only in the browser. Everything that touches the kit lives here.
import { useMemo } from 'react'
import { Networks } from '@stellar-wallets-kit/core'
import { defaultModules } from '@stellar-wallets-kit/kit/modules/utils'
import { SwkAppLightTheme } from '@stellar-wallets-kit/kit/types'
import {
  KitProvider,
  useAddress,
  useKitActions,
  useKitModals,
  useNetwork,
} from '@stellar-wallets-kit/react'
import type { WalletApi } from '@/components/wallet/context'
import type { SwkAppTheme } from '@stellar-wallets-kit/kit/types'
import { WalletContext } from '@/components/wallet/context'

// Module identities must stay stable, so the config is built once at load.
const config = {
  modules: defaultModules(),
  storageNamespace: 'decoy:wallet:',
  network: Networks.TESTNET,
}

const theme: SwkAppTheme = {
  ...SwkAppLightTheme,
  background: '#FDFEFF',
  'background-secondary': '#E6F8FF',
  'foreground-strong': '#0B2A3D',
  foreground: '#104E6F',
  'foreground-secondary': '#1E7EA0',
  primary: '#A9E4F7',
  'primary-foreground': '#0B2A3D',
  border: '#A9E4F7',
  'border-radius': '24px',
  'font-family': '"Manrope Variable", ui-sans-serif, system-ui, sans-serif',
}

function Bridge({ children }: { children: React.ReactNode }) {
  const address = useAddress()
  const network = useNetwork()
  const { signTransaction, disconnect } = useKitActions()
  const { authModal } = useKitModals()

  const value = useMemo<WalletApi>(
    () => ({
      status: 'ready',
      address,
      wrongNetwork: network !== Networks.TESTNET,
      connect: async () => {
        try {
          await authModal()
        } catch {
          // Closing the modal rejects; that is not an error for the user.
        }
      },
      disconnect,
      sign: async (xdr, signer) =>
        (
          await signTransaction(xdr, {
            address: signer,
            networkPassphrase: Networks.TESTNET,
          })
        ).signedTxXdr,
    }),
    [address, network, authModal, disconnect, signTransaction],
  )

  return (
    <WalletContext.Provider value={value}>{children}</WalletContext.Provider>
  )
}

export default function KitBridge({ children }: { children: React.ReactNode }) {
  return (
    <KitProvider config={config} theme={theme}>
      <Bridge>{children}</Bridge>
    </KitProvider>
  )
}
