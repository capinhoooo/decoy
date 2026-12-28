// The API allows 120 requests a minute per IP (RATE_LIMIT_MAX), shared by every route. One page
// load makes about six calls, so an unpaced suite hits 429. Each worker spaces its API calls out;
// E2E_API_PER_MIN is the budget per worker (default 45, two workers stay under 100).
const perMinute = Number(process.env.E2E_API_PER_MIN ?? 45)

let next = 0

export async function pace(): Promise<void> {
  if (perMinute <= 0) return
  const now = Date.now()
  const at = Math.max(now, next)
  next = at + 60_000 / perMinute
  if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now))
}

/** Waits until earlier calls have drained, so a test starts with an empty queue. */
export async function drained(): Promise<void> {
  if (perMinute <= 0) return
  const gap = 60_000 / perMinute
  while (next - Date.now() > gap)
    await new Promise((resolve) => setTimeout(resolve, 250))
}
