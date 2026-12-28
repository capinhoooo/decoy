import {
  commitmentSchema,
  errorsSchema,
  fleetSchema,
  getApi,
  proofsSchema,
  statusSchema,
} from './api'
import {
  apiResponse,
  contractHref,
  expect,
  hydrated,
  shorten,
  test,
  visit,
} from './fixtures'
import { kv } from './layout'
import { units } from './units'

test('the hunt header and facts match the API', async ({ page }) => {
  const proofs = apiResponse(page, '/v1/proofs')
  const fleet = apiResponse(page, '/v1/fleet')
  const status = apiResponse(page, '/v1/status')
  await visit(page, '/hunt')
  const p = proofsSchema.parse(await (await proofs).json())
  const f = fleetSchema.parse(await (await fleet).json())
  const s = statusSchema.parse(await (await status).json())

  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'decoy, get paid on chain',
  )
  await expect(kv(page, 'Bounty')).toHaveText(`${units(p.bounty)} XLM`)
  const decoy = f.pools[0]?.address ?? ''
  await expect(kv(page, 'Decoy (pool 0)').getByRole('link')).toHaveAttribute(
    'href',
    contractHref(decoy),
  )
  await expect(kv(page, 'Tripwire').getByRole('link')).toHaveText(
    shorten(s.tripwire),
  )
  await expect(kv(page, 'Tripwire').getByRole('link')).toHaveAttribute(
    'href',
    contractHref(s.tripwire),
  )
})

test('the plugin commands are the ones the README documents', async ({
  page,
}) => {
  await visit(page, '/hunt')
  for (const cmd of [
    'stellar decoy status',
    'stellar decoy scaffold my-exploit',
    'stellar decoy hunt --wasm target/wasm32v1-none/release/my_exploit.wasm',
    'stellar decoy claim --exploit C...',
  ]) {
    await expect(
      page.locator('code').filter({ hasText: cmd }).first(),
    ).toContainText(cmd)
  }
})

test('the claim error table uses the names from /v1/errors', async ({
  page,
}) => {
  const errors = apiResponse(page, '/v1/errors')
  await visit(page, '/hunt')
  const map = errorsSchema.parse(await (await errors).json())
  const table = page.getByRole('table', { name: 'Claim error codes' })
  const rows = table.locator('tbody tr')
  await expect(rows).toHaveCount(10)
  for (const code of [1, 3, 4, 5, 10, 13, 14, 18, 19, 1000]) {
    const name = (code === 1000 ? map.pool : map.tripwire)[String(code)]
    expect(name, `API has no name for #${code}`).toBeTruthy()
    await expect(
      table.locator('tr', { hasText: new RegExp(`^#${code}(?!\\d)`) }),
    ).toContainText(name)
  }
})

const hunter = 'GAQQQ4Z5AQXR6N7Q3WP52CZZAXHKM5VITOV3OJLPNH7F6GX3MSVI4O6Z'
const exploit = 'CDWZEFG5YBCVX674W6HUDFOMFP3YRENJZUBSSDJ6DLBTRFI67NGZCKZQ'
const salt = 'a'.repeat(64)

test('the commitment calculator returns what the tripwire computes', async ({
  page,
}) => {
  const expected = await getApi(
    `/v1/commitment?${new URLSearchParams({ hunter, exploit, salt })}`,
    commitmentSchema,
  )
  await visit(page, '/hunt')
  await hydrated(page, '#c-hunter')
  await page.getByLabel('Hunter (G... or C...)').fill(hunter)
  await page
    .getByLabel('Exploit contract (C...)', { exact: true })
    .last()
    .fill(exploit)
  await page.getByLabel('Salt (64 hex characters)').fill(salt)
  const answer = apiResponse(page, '/v1/commitment')
  await page.getByRole('button', { name: 'Compute commitment' }).click()
  expect((await answer).status()).toBe(200)
  await expect(kv(page, 'Commitment')).toHaveText(expected.commitment)
  await expect(kv(page, 'Committed at')).toHaveText(
    expected.committedAt === null
      ? 'Not committed on chain yet'
      : `Ledger ${expected.committedAt.toLocaleString('en-US')}`,
  )
})

test('the calculator validates before it asks the API', async ({
  page,
  watch,
}) => {
  await visit(page, '/hunt')
  await hydrated(page, '#c-hunter')
  await page.getByLabel('Hunter (G... or C...)').fill('GNOTAREALKEY')
  await page
    .getByLabel('Exploit contract (C...)', { exact: true })
    .last()
    .fill('nope')
  await page.getByLabel('Salt (64 hex characters)').fill('abc')
  await page.getByRole('button', { name: 'Compute commitment' }).click()
  await expect(
    page.getByText('Enter a valid G... account or C... contract address.'),
  ).toBeVisible()
  await expect(
    page.getByText('Enter a valid C... contract address.'),
  ).toBeVisible()
  await expect(
    page.getByText('Salt must be exactly 64 hex characters.'),
  ).toBeVisible()
  await page.waitForTimeout(500)
  expect(watch.requestsTo(/\/v1\/commitment/)).toHaveLength(0)
})

test('Random fills a 64-hex salt', async ({ page }) => {
  await visit(page, '/hunt')
  await hydrated(page, '#c-salt')
  await page
    .locator('#c-salt')
    .locator('xpath=following-sibling::button')
    .click()
  await expect(page.locator('#c-salt')).toHaveValue(/^[0-9a-f]{64}$/)
})

test('an HTML payload in the calculator is rejected and never rendered', async ({
  page,
  watch,
}) => {
  const dialogs: Array<string> = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  const payload = '<img src=x onerror=alert(1)>'
  await visit(page, '/hunt')
  await hydrated(page, '#c-hunter')
  await page.getByLabel('Hunter (G... or C...)').fill(payload)
  await page
    .getByLabel('Exploit contract (C...)', { exact: true })
    .last()
    .fill(payload)
  await page.getByLabel('Salt (64 hex characters)').fill(payload)
  await page.getByRole('button', { name: 'Compute commitment' }).click()
  await expect(
    page.getByText('Salt must be exactly 64 hex characters.'),
  ).toBeVisible()
  await page.waitForTimeout(500)
  expect(watch.requestsTo(/\/v1\/commitment/)).toHaveLength(0)
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  expect(await page.content()).not.toContain('<img src=x onerror')
  expect(dialogs).toEqual([])
})
