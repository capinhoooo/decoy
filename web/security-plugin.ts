import { definePlugin } from 'nitro'
import type { NitroRuntimeHooks } from 'nitro/types'

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null

// h3 keeps only error headers on responses with status 400 or more, so route-rule headers would
// vanish from the 404 page. Copy them back after the response exists.
const restoreHeaders: NitroRuntimeHooks['response'] = (res, event) => {
  if (res.status < 400) return
  const rules: unknown = event.req.context?.routeRules
  const rule = isRecord(rules) ? rules.headers : undefined
  const options = isRecord(rule) ? rule.options : undefined
  if (!isRecord(options)) return
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === 'string') res.headers.set(key, value)
  }
}

export default definePlugin((nitroApp) => {
  nitroApp.hooks.hook('response', restoreHeaders)
})
