import { alertsSchema, eventsSchema, proofsSchema } from './api'
import { apiResponse, expect, shorten, test, txHref, visit } from './fixtures'

test('the claim story shows the claim transaction from /v1/proofs', async ({
  page,
}) => {
  const proofs = apiResponse(page, '/v1/proofs')
  await visit(page, '/timeline')
  const p = proofsSchema.parse(await (await proofs).json())
  const claim = p.transactions.find((t) => t.hash === p.demo.claimTx)

  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'One transaction. Three effects.',
  )
  await expect(
    page.getByRole('link', { name: shorten(p.demo.claimTx, 8, 8) }).first(),
  ).toHaveAttribute('href', txHref(p.demo.claimTx))
  if (claim)
    await expect(
      page
        .getByText(`ledger ${claim.ledger.toLocaleString('en-US')}`)
        .filter({ visible: true })
        .first(),
    ).toBeVisible()
  for (const step of [
    'The exploit ran',
    'The bounty paid',
    'Every pool froze',
  ]) {
    await expect(page.getByText(step)).toBeVisible()
  }
})

test('the full lifecycle links every recorded transaction', async ({
  page,
}) => {
  const proofs = apiResponse(page, '/v1/proofs')
  await visit(page, '/timeline')
  const p = proofsSchema.parse(await (await proofs).json())
  await expect(
    page.getByRole('heading', { name: 'Full lifecycle' }),
  ).toBeVisible()
  const hrefs = await page
    .locator('a[href*="/tx/"]')
    .evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))
  const linked = new Set(hrefs)
  const missing = p.transactions
    .filter((t) => !linked.has(txHref(t.hash)))
    .map((t) => t.label)
  expect(missing).toEqual([])
})

test('live monitors list the alerts the API returned', async ({ page }) => {
  const alerts = apiResponse(page, '/v1/alerts')
  await visit(page, '/timeline')
  const a = alertsSchema.parse(await (await alerts).json())
  const section = page.getByRole('region', { name: 'Live monitors' })
  await section.scrollIntoViewIfNeeded()
  if (a.alerts.length === 0) {
    await expect(section.getByText('No alerts yet.')).toBeVisible()
    return
  }
  await expect(section.locator('li')).toHaveCount(a.alerts.length)
  await expect(section.locator('li').first()).toContainText(
    a.alerts[0]?.severity ?? '',
  )
  await expect(section.locator('li').first()).toContainText(
    `ledger ${(a.alerts[0]?.ledger ?? 0).toLocaleString('en-US')}`,
  )
})

test('recent on-chain activity lists the newest events from /v1/events', async ({
  page,
}) => {
  const events = apiResponse(page, '/v1/events')
  await visit(page, '/timeline')
  const e = eventsSchema.parse(await (await events).json())
  const section = page.getByRole('region', { name: 'Recent on-chain activity' })
  await section.scrollIntoViewIfNeeded()
  const shown = Math.min(12, e.events.length)
  if (shown === 0) {
    await expect(section.locator('li')).toHaveCount(0)
    return
  }
  await expect(section.locator('li')).toHaveCount(shown)
  for (const [i, ev] of e.events.slice(0, shown).entries()) {
    const item = section.locator('li').nth(i)
    await expect(item).toContainText(
      `ledger ${ev.ledger.toLocaleString('en-US')}`,
    )
    await expect(
      item.getByRole('link', { name: shorten(ev.txHash, 8, 8) }),
    ).toHaveAttribute('href', txHref(ev.txHash))
  }
})

test('the refusals the contracts enforce are listed', async ({ page }) => {
  await visit(page, '/timeline')
  await expect(
    page.getByRole('heading', { name: 'Refusals the contracts enforce' }),
  ).toBeVisible()
  await expect(page.getByText(/expected .+, got /).first()).toBeVisible()
})
