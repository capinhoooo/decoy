import { Component, Suspense, lazy, useEffect, useState } from 'react'
import {
  WalletContext,
  loadingWallet,
  unavailableWallet,
} from '@/components/wallet/context'

// The kit is a beta: it loads only in the browser, behind this boundary, so read-only pages never depend on it.
const KitBridge = lazy(() => import('@/components/wallet/KitBridge'))

class WalletBoundary extends Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: unknown) {
    console.error('wallet kit failed to load', error)
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export default function WalletScope({
  children,
}: {
  children: React.ReactNode
}) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    // Let the first data requests finish before the heavy kit chunk starts parsing.
    const id = setTimeout(() => setMounted(true), 2500)
    return () => clearTimeout(id)
  }, [])

  const loading = (
    <WalletContext.Provider value={loadingWallet}>
      {children}
    </WalletContext.Provider>
  )
  if (!mounted) return loading
  return (
    <WalletBoundary
      fallback={
        <WalletContext.Provider value={unavailableWallet}>
          {children}
        </WalletContext.Provider>
      }
    >
      <Suspense fallback={loading}>
        <KitBridge>{children}</KitBridge>
      </Suspense>
    </WalletBoundary>
  )
}
