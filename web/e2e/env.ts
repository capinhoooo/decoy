export const BASE_URL = (
  process.env.BASE_URL ?? 'http://localhost:3200'
).replace(/\/$/, '')
export const API_URL = (process.env.API_URL ?? 'http://localhost:3700').replace(
  /\/$/,
  '',
)
export const API_ORIGIN = new URL(API_URL).origin
export const BASE_ORIGIN = new URL(BASE_URL).origin
export const IS_HTTPS = BASE_ORIGIN.startsWith('https:')
