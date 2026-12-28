import { readFileSync } from 'node:fs'
import { API_ORIGIN } from './env'
import { expect, hydrated, test, visit } from './fixtures'
import type { Page, Route } from '@playwright/test'

// The browser claim up to the wallet step. The API (/v1/zk, leaves and the relayer) is mocked
// with page.route in this file only; the Wasm, the SRS, the worker and the CSP are the real ones.

const h = (c: string) => c.repeat(64)
const CLAIMER = 'CDZOQRGYXV3SSWECB3R4CHZNEQQ6DAXFTM2Y2ZFLIR3WTG2W3LQ476ZF'
const TRIPWIRE = 'CDJAZSFATL3YGUR6U7ETOZGLLLHULL5MZ75U3MPEYRHVLAR5MDV33R66'
const DECOY = 'CAV2SXLXOGVEKH5E6LS3OGAUKA4472W3NRSSSAQUQ6FNBSI3X76PBQJ4'
const PROD = 'CDUIVB7IYCSZ4LXBGSGEYUR4L22ZN7HZDDWRT7SBKSCPEDH3ZAHYXWH3'
const KEY = 'decoy:zk-claim:v1'
const CORS = { 'access-control-allow-origin': '*' }

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify(body),
  })

function zkView(state: 'Armed' | 'Frozen') {
  return {
    deployed: true,
    network: 'testnet',
    claimer: CLAIMER,
    tripwire: TRIPWIRE,
    decoy: DECOY,
    production: [PROD],
    status:
      state === 'Armed'
        ? { state, reason: null, by: null, ledger: null }
        : { state, reason: 'Claimed', by: CLAIMER, ledger: 5 },
    versions: [2, 2],
    tree: { depth: 20, nextIndex: 0, latestRoot: null },
    events: [],
    claims: [],
    limits: {
      claimInstructions: null,
      instructionLimit: 400_000_000,
      envelopeBytes: null,
      feeChargedStroops: null,
    },
  }
}

async function mockApi(page: Page, state: 'Armed' | 'Frozen' = 'Armed') {
  const relayed: Array<string> = []
  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    if (req.method() === 'OPTIONS')
      return route.fulfill({
        status: 204,
        headers: {
          ...CORS,
          'access-control-allow-headers': '*',
          'access-control-allow-methods': '*',
        },
      })
    if (pathname === '/v1/zk') return json(route, 200, zkView(state))
    if (pathname === '/v1/zk/leaves')
      return json(route, 200, { claimer: CLAIMER, leaves: [], nextIndex: 0 })
    if (pathname === '/v1/errors')
      return json(route, 200, { tripwire: {}, pool: {} })
    if (pathname.startsWith('/v1/zk/relay/')) {
      relayed.push(pathname)
      return json(route, 404, {
        statusCode: 404,
        code: 'NOT_ENABLED',
        message: 'off',
      })
    }
    return route.continue()
  })
  return relayed
}

const seed = (page: Page, flow: unknown) =>
  page.addInitScript(
    ([k, v]) => sessionStorage.setItem(k, v),
    [KEY, JSON.stringify(flow)],
  )

const exploit = {
  origin: 'fresh',
  name: 'x',
  size: 10,
  wasmHash: h('a'),
  wasmB64: null,
}
const note = {
  nullifier: h('1'),
  secret: h('2'),
  leaf: h('3'),
}
const COMMITTED = { v: 1, exploit, note, commit: { txHash: h('c'), ledger: 7 } }

const step = (page: Page, id: string) => page.locator(`#step-${id}`)

test('builds a fresh exploit, makes a note, and resumes after a reload', async ({
  page,
}) => {
  await mockApi(page)
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-exploit')
  const exploitStep = step(page, 'exploit')
  await exploitStep.getByRole('button', { name: 'Build it' }).click()
  const hash = (await exploitStep.getByTestId('wasm-hash').textContent()) ?? ''
  expect(hash).toMatch(/^[0-9a-f]{64}$/)
  const reference = readFileSync('public/zk/reference-exploit.wasm')
  expect(hash).not.toBe(
    (await import('node:crypto'))
      .createHash('sha256')
      .update(reference)
      .digest('hex'),
  )

  await step(page, 'note').getByRole('button', { name: 'Make my note' }).click()
  const leaf =
    (await step(page, 'note').getByTestId('leaf').textContent()) ?? ''
  expect(leaf).toMatch(/^[0-9a-f]{64}$/)

  const download = page.waitForEvent('download')
  await step(page, 'note')
    .getByRole('button', { name: 'Download note' })
    .click()
  const file = JSON.parse(
    readFileSync(await (await download).path(), 'utf8'),
  ) as Record<string, string>
  expect(Object.keys(file).sort()).toEqual([
    'leaf',
    'nullifier',
    'secret',
    'wasmHash',
  ])
  expect(file.leaf).toBe(leaf)
  expect(file.wasmHash).toBe(hash)

  await page.reload()
  await expect(step(page, 'exploit').getByTestId('wasm-hash')).toHaveText(hash)
  await expect(step(page, 'note').getByTestId('leaf')).toHaveText(leaf)
  await expect(step(page, 'commit').getByRole('status')).toHaveText('Ready')
})

test('commit needs a wallet, and nothing is signed or sent without one', async ({
  page,
  watch,
}) => {
  await mockApi(page)
  await seed(page, { v: 1, exploit, note })
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-exploit')
  const commit = step(page, 'commit')
  await expect(
    commit.getByRole('button', { name: 'Commit with my wallet' }),
  ).toBeDisabled()
  await expect(commit.getByText(/wallet/i).first()).toBeVisible()
  await expect(
    step(page, 'announce').getByRole('button', { name: 'Announce' }),
  ).toBeDisabled()
  expect(watch.writes).toEqual([])
})

test('a frozen fleet disables the whole flow and says why', async ({
  page,
}) => {
  await mockApi(page, 'Frozen')
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-exploit')
  await expect(
    page.getByRole('alert').filter({ hasText: 'fleet is frozen' }),
  ).toBeVisible()
  await expect(
    step(page, 'exploit').getByRole('button', { name: 'Build it' }),
  ).toBeDisabled()
})

test('a relayer that is off is reported as off, not as a bug', async ({
  page,
  watch,
}) => {
  watch.allow(/404.*\/v1\/zk\/relay\//)
  const relayed = await mockApi(page)
  await seed(page, { v: 1, exploit, note, commit: COMMITTED.commit })
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-exploit')
  await step(page, 'announce').getByRole('button', { name: 'Announce' }).click()
  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'The relayer is off on this deployment' }),
  ).toBeVisible()
  await expect(step(page, 'announce').getByRole('alert')).toContainText(
    'switched off',
  )
  expect(relayed).toEqual(['/v1/zk/relay/announce'])
})

test('the recipient is a brand-new account or a validated address', async ({
  page,
  watch,
}) => {
  // Horizon answers 404 for an account that does not exist yet, which is the point.
  watch.allow(/404.*horizon-testnet/)
  await mockApi(page)
  await page.route('https://horizon-testnet.stellar.org/**', (r) =>
    r.fulfill({
      status: 404,
      headers: CORS,
      contentType: 'application/json',
      body: '{}',
    }),
  )
  const done = { txHash: null }
  await seed(page, {
    ...COMMITTED,
    announce: { txHash: null, exploit: CLAIMER },
    upload: done,
    deploy: done,
    fund: { txHashes: [] },
  })
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-exploit')
  const r = step(page, 'recipient')
  await r.getByRole('radio', { name: 'Paste an address' }).click()
  await r.getByLabel('G address or C smart account').fill('GNOPE')
  await r.getByRole('button', { name: 'Use this address' }).click()
  await expect(r.getByRole('alert')).toContainText('not a valid')

  await r.getByRole('radio', { name: 'Generate a brand-new account' }).click()
  await r.getByRole('button', { name: 'Generate account' }).click()
  const pub = (await r.getByTestId('new-account').textContent()) ?? ''
  expect(pub).toMatch(/^G[A-Z2-7]{55}$/)
  const use = r.getByRole('button', { name: 'Use this account' })
  await expect(use).toBeDisabled()
  const secret = page.waitForEvent('download')
  await r.getByRole('button', { name: 'Download secret key' }).click()
  const saved = JSON.parse(
    readFileSync(await (await secret).path(), 'utf8'),
  ) as Record<string, string>
  expect(saved.publicKey).toBe(pub)
  expect(saved.secret).toMatch(/^S[A-Z2-7]{55}$/)
  await r.getByLabel(/I saved the secret key/).check()
  await use.click()
  await expect(r.getByText(pub)).toBeVisible()
  await expect(step(page, 'prove').getByRole('status').first()).toHaveText(
    'Ready',
  )
})
