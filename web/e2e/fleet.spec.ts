import { fleetSchema, statusSchema } from './api'
import {
  apiResponse,
  contractHref,
  expect,
  shorten,
  test,
  visit,
} from './fixtures'
import { kv } from './layout'
import { units, versionLabel } from './units'

async function load(page: Parameters<typeof visit>[0]) {
  const status = apiResponse(page, '/v1/status')
  const fleet = apiResponse(page, '/v1/fleet')
  await visit(page, '/fleet')
  return {
    status: statusSchema.parse(await (await status).json()),
    fleet: fleetSchema.parse(await (await fleet).json()),
  }
}

test('the header and tripwire card match /v1/status', async ({ page }) => {
  const { status, fleet } = await load(page)
  const armed = status.status.state === 'armed'

  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'fleet, live',
  )
  await expect(
    page.getByText(`${fleet.pools.length} pools`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(armed ? 'Armed' : 'Frozen', { exact: true }).first(),
  ).toBeVisible()

  // The ledger moves every 5 s; the page may only be at or past the response it rendered.
  const pill = await page.getByText(/^ledger [\d,]+$/).textContent()
  const shown = Number((pill ?? '').replace(/\D/g, ''))
  expect(shown).toBeGreaterThanOrEqual(status.latestLedger)
  expect(shown).toBeLessThan(status.latestLedger + 60)

  const card = page.locator('dl').first()
  await expect(
    card.getByRole('link', { name: shorten(status.tripwire) }),
  ).toHaveAttribute('href', contractHref(status.tripwire))
  await expect(kv(card, 'State')).toHaveText(
    armed
      ? 'Armed'
      : status.status.state === 'frozen' && status.status.reason === 'claimed'
        ? 'Frozen by a claim'
        : 'Frozen by a breach',
  )
  await expect(kv(card, 'Bounty')).toHaveText(
    `${units(status.config.bounty)} XLM`,
  )
  await expect(kv(card, 'Tag')).toHaveText(status.config.tag)
  if (status.tagHash)
    await expect(kv(card, 'Tag hash')).toHaveText(shorten(status.tagHash, 8, 8))
  await expect(kv(card, 'Fleet identical')).toHaveText(
    status.identical ? /^Yes/ : 'No',
  )
  if (status.status.state === 'frozen') {
    await expect(kv(card, 'Frozen at ledger')).toHaveText(
      status.status.ledger.toLocaleString('en-US'),
    )
  }
})

test('the pool table has one row per pool with the same ids and versions', async ({
  page,
}) => {
  const { fleet } = await load(page)
  const rows = page
    .getByRole('table', { name: 'Pools in the fleet' })
    .locator('tbody tr')
  await expect(rows).toHaveCount(fleet.pools.length)

  for (const [i, pool] of fleet.pools.entries()) {
    const row = rows.nth(i)
    await expect(
      row.getByRole('link', { name: shorten(pool.address) }).first(),
    ).toHaveAttribute('href', contractHref(pool.address))
    await expect(row).toContainText(`Pool ${pool.index}`)
    await expect(row).toContainText(pool.role)
    await expect(row).toContainText(versionLabel(pool.version))
    await expect(row).toContainText(pool.paused ? 'paused' : 'open')
    if (pool.executable?.type === 'externalRef')
      await expect(row).toContainText('ExternalRef')
  }
})

test('every pool shows as a tile and in the keeper panel', async ({ page }) => {
  const { fleet } = await load(page)
  for (const pool of fleet.pools) {
    const links = page.getByRole('link', { name: shorten(pool.address) })
    // Tile, table row and keeper row.
    await expect(links).toHaveCount(3)
  }
})
