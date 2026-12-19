import { z } from 'zod'

const KEY = 'decoy:commits'

const commitSchema = z.object({
  hunter: z.string(),
  exploit: z.string(),
  salt: z.string().regex(/^[0-9a-f]{64}$/),
  commitment: z.string().regex(/^[0-9a-f]{64}$/),
  savedAt: z.number(),
})

export type SavedCommit = z.infer<typeof commitSchema>

export function loadCommits(): Array<SavedCommit> {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (!raw) return []
    return z.array(commitSchema).parse(JSON.parse(raw))
  } catch {
    return []
  }
}

export function saveCommit(c: SavedCommit): Array<SavedCommit> {
  const next = [
    c,
    ...loadCommits().filter((x) => x.commitment !== c.commitment),
  ].slice(0, 20)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage can be blocked; the commit is still on chain and shown for this session.
  }
  return next
}

export function removeCommit(commitment: string): Array<SavedCommit> {
  const next = loadCommits().filter((x) => x.commitment !== commitment)
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Ignored for the same reason as saveCommit.
  }
  return next
}
