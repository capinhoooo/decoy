import { fleetSchema } from './api'
import { apiResponse, expect, test, visit } from './fixtures'

// Signing needs a wallet password (Albedo), so a browser test cannot do it. These tests prove
// the UI around it: without a wallet nothing can be sent and every disabled button says why.
// The signing step itself is a manual check, see web/README.md.

const connectFirst = 'Connect a wallet first.'

test('/fleet keeper actions are disabled without a wallet and say why', async ({
  page,
}) => {
  const fleet = apiResponse(page, '/v1/fleet')
  await visit(page, '/fleet')
  const f = fleetSchema.parse(await (await fleet).json())

  const panel = page.getByRole('region', { name: 'Keeper actions' })
  await panel.scrollIntoViewIfNeeded()
  await expect(
    panel.getByRole('button', { name: 'Connect wallet' }),
  ).toBeEnabled()
  await expect(panel.getByRole('button', { name: 'Disconnect' })).toHaveCount(0)

  await expect(
    panel.getByRole('button', { name: 'Poke', exact: true }),
  ).toHaveCount(f.pools.length)
  for (const button of await panel
    .getByRole('button', { name: /^(Poke|Trip breach|Bump TTLs)$/ })
    .all()) {
    await expect(button).toBeDisabled()
  }
  for (const pool of f.pools) {
    await expect(panel.locator(`#poke-${pool.index}-why`)).toHaveText(
      `Poke: ${connectFirst}`,
    )
    await expect(panel.locator(`#trip-${pool.index}-why`)).toHaveText(
      `Trip breach: ${connectFirst}`,
    )
  }
  await expect(panel.getByText(connectFirst, { exact: true })).toBeVisible()
})

test('/hunt commit and claim are disabled without a wallet', async ({
  page,
}) => {
  await visit(page, '/hunt')
  const flow = page.getByRole('region', { name: 'Hunt from the browser' })
  await flow.scrollIntoViewIfNeeded()

  await expect(
    flow.getByRole('button', { name: 'Connect wallet' }),
  ).toBeEnabled()
  const commit = flow.getByRole('button', { name: 'Commit', exact: true })
  await expect(commit).toBeDisabled()
  await expect(flow.getByText(connectFirst)).toBeVisible()
  await expect(
    flow.getByText('No commits saved in this browser yet.'),
  ).toBeVisible()
  await expect(flow.getByRole('button', { name: /^Claim/ })).toHaveCount(0)

  // The salt is generated in the browser: 64 hex characters, never empty.
  await expect(flow.getByLabel(/^Salt/)).toHaveValue(/^[0-9a-f]{64}$/)
  await expect(flow.getByLabel('Exploit contract (C...)')).toHaveValue('')
})

test('the commit explains the next missing input once the exploit is typed', async ({
  page,
}) => {
  await visit(page, '/hunt')
  const flow = page.getByRole('region', { name: 'Hunt from the browser' })
  await flow.scrollIntoViewIfNeeded()
  await flow.getByLabel('Exploit contract (C...)').fill('not-a-contract')
  await expect(
    flow.getByRole('button', { name: 'Commit', exact: true }),
  ).toBeDisabled()
  // The wallet reason comes first, so the button never offers a path that cannot work.
  await expect(flow.getByText(connectFirst)).toBeVisible()
})

test('Connect wallet opens the picker without sending anything', async ({
  page,
  watch,
}) => {
  await visit(page, '/fleet')
  const panel = page.getByRole('region', { name: 'Keeper actions' })
  await panel.scrollIntoViewIfNeeded()
  await panel.getByRole('button', { name: 'Connect wallet' }).click()
  await expect(
    page.getByText(/Albedo|xBull|Freighter|Hana|Lobstr/i).first(),
  ).toBeVisible()
  // Opening the picker is a UI step: no transaction, no RPC call, no POST of any kind.
  expect(watch.writes).toEqual([])
})
