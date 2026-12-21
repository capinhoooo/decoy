import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import LenisSmoothScrollProvider from '@/providers/LenisSmoothScrollProvider'
import ErrorPage from '@/components/ErrorPage'
import NotFound from '@/components/NotFound'
import SiteHeader from '@/components/SiteHeader'
import SiteFooter from '@/components/SiteFooter'
import { config } from '@/config'
import appCss from '@/styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()(
  {
    errorComponent: ({ error, reset }) => (
      <ErrorPage error={error} reset={reset} />
    ),
    notFoundComponent: NotFound,
    head: () => ({
      meta: [
        { charSet: 'utf-8' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { title: 'Decoy: the hack is the off switch' },
        { name: 'description', content: config.appDescription },
        { name: 'theme-color', content: '#E6F8FF' },
      ],
      links: [
        { rel: 'stylesheet', href: appCss },
        { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      ],
    }),
    component: RootLayout,
    shellComponent: RootDocument,
  },
)

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}

function RootLayout() {
  return (
    <>
      <LenisSmoothScrollProvider />
      <SiteHeader />
      <div className="overflow-x-clip">
        <Outlet />
        <SiteFooter />
      </div>
    </>
  )
}
