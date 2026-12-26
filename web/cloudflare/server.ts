// Cloudflare Worker entry: TanStack Start's handler plus the same page headers Nitro adds elsewhere.
import handler from '@tanstack/react-start/server-entry'
import { securityHeaders } from '../security-headers'

const headers = securityHeaders(
  {
    VITE_API_URL: import.meta.env.VITE_API_URL,
    VITE_RPC_URL: import.meta.env.VITE_RPC_URL,
  },
  import.meta.env.PROD,
)

export default {
  async fetch(req: Request): Promise<Response> {
    const res = await handler.fetch(req)
    const out = new Response(res.body, res)
    for (const [k, v] of Object.entries(headers)) out.headers.set(k, v)
    return out
  },
}
