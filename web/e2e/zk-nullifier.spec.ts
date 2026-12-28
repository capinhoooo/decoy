import { webRun } from '../src/data/zk-web.slim.json'
import { getApi, zkSchema } from './api'
import { apiResponse, expect, hydrated, test, visit } from './fixtures'
import { recordedZk } from './recorded'
import type { Page } from '@playwright/test'

const NULLIFIER_API = /\/v1\/zk\/nullifier\//

async function open(page: Page) {
  await visit(page, '/zk')
  await hydrated(page, '#nullifier')
  return page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Check a nullifier' }) })
}

async function check(section: ReturnType<Page['locator']>, value: string) {
  await section.getByLabel('Nullifier hash (64 hex characters)').fill(value)
  await section.getByRole('button', { name: 'Check' }).click()
}

const randomHex = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

test('@zk the nullifier of a claim is Spent', async ({ page }) => {
  const zk = await getApi('/v1/zk', zkSchema)
  const claim = zk.claims.at(0)
  const section = await open(page)
  if (claim) {
    const answer = apiResponse(page, `/v1/zk/nullifier/${claim.nullifierHash}`)
    await check(section, claim.nullifierHash)
    expect((await answer).status()).toBe(200)
    await expect(section.getByText('From recorded proof')).toHaveCount(0)
  } else {
    // A freshly armed live fleet has no claim yet: the browser claim on an earlier claimer stays spent.
    await check(section, webRun.nullifierHash)
    await expect(section.getByText('From recorded proof')).toBeVisible()
  }
  await expect(section.getByText('Spent', { exact: true })).toBeVisible()
  await expect(
    section.getByText('A claim has used this nullifier hash.'),
  ).toBeVisible()
})

test('@zk a random 64-hex hash is Not spent', async ({ page }) => {
  const hash = randomHex()
  const section = await open(page)
  const answer = apiResponse(page, `/v1/zk/nullifier/${hash}`)
  await check(section, hash)
  expect((await answer).status()).toBe(200)
  await expect(section.getByText('Not spent', { exact: true })).toBeVisible()
  await expect(
    section.getByText('No claim has used this nullifier hash.'),
  ).toBeVisible()
})

test('@zk upper case and padding are folded before the check', async ({
  page,
}) => {
  const section = await open(page)
  const answer = apiResponse(
    page,
    `/v1/zk/nullifier/${recordedZk.zk.nullifierHash}`,
  )
  await check(section, `  ${recordedZk.zk.nullifierHash.toUpperCase()}  `)
  await answer
  await expect(section.getByText('Spent', { exact: true })).toBeVisible()
})

test('@zk the recorded-claim shortcut fills the field and checks as Spent', async ({
  page,
}) => {
  const section = await open(page)
  await section
    .getByRole('button', { name: 'Use the hash from the recorded claim' })
    .click()
  await expect(
    section.getByLabel('Nullifier hash (64 hex characters)'),
  ).toHaveValue(recordedZk.zk.nullifierHash)
  await section.getByRole('button', { name: 'Check' }).click()
  await expect(section.getByText('Spent', { exact: true })).toBeVisible()
})

for (const [name, value, message] of [
  ['empty', '', 'Paste a nullifier hash first.'],
  [
    'too short',
    'abc123',
    'A nullifier hash is exactly 64 hex characters (0 to 9, a to f).',
  ],
  [
    'not hex',
    'z'.repeat(64),
    'A nullifier hash is exactly 64 hex characters (0 to 9, a to f).',
  ],
  [
    '65 characters',
    'a'.repeat(65),
    'A nullifier hash is exactly 64 hex characters (0 to 9, a to f).',
  ],
] as const) {
  test(`@zk invalid input (${name}) shows the message and sends no request`, async ({
    page,
    watch,
  }) => {
    const section = await open(page)
    const before = watch.requestsTo(NULLIFIER_API).length
    await check(section, value)
    await expect(section.getByRole('alert')).toHaveText(message)
    await expect(
      section.getByLabel('Nullifier hash (64 hex characters)'),
    ).toHaveAttribute('aria-invalid', 'true')
    // Give a stray request time to leave before counting.
    await page.waitForTimeout(500)
    expect(watch.requestsTo(NULLIFIER_API).length).toBe(before)
  })
}

test('@zk an HTML payload is rejected, sends no request and is never rendered as HTML', async ({
  page,
  watch,
}) => {
  const dialogs: Array<string> = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  const payload = '<img src=x onerror=alert(1)>'
  const section = await open(page)
  await check(section, payload)
  await expect(section.getByRole('alert')).toHaveText(
    'A nullifier hash is exactly 64 hex characters (0 to 9, a to f).',
  )
  await page.waitForTimeout(500)
  expect(watch.requestsTo(NULLIFIER_API)).toHaveLength(0)
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  expect(await section.locator('[onerror]').count()).toBe(0)
  expect(await page.content()).not.toContain('<img src=x onerror')
  expect(dialogs).toEqual([])
})
