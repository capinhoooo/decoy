import { proofsSchema, verifySchema } from './api'
import {
  accountHref,
  apiResponse,
  contractHref,
  expect,
  shorten,
  test,
  txHref,
  visit,
} from './fixtures'
import { recordedZk } from './recorded'

test('/proofs matches /v1/proofs: contracts, count and every transaction', async ({
  page,
}) => {
  const proofs = apiResponse(page, '/v1/proofs')
  await visit(page, '/proofs')
  const p = proofsSchema.parse(await (await proofs).json())

  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'on the record',
  )
  await expect(
    page.getByText(`${p.transactions.length} transactions`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('main').getByText(`Stellar ${p.network}`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: shorten(p.contracts.tripwire) }).first(),
  ).toHaveAttribute('href', contractHref(p.contracts.tripwire))
  await expect(
    page.getByRole('link', { name: shorten(p.contracts.decoy) }).first(),
  ).toHaveAttribute('href', contractHref(p.contracts.decoy))

  const table = page.getByRole('table', { name: 'Recorded transactions' })
  const rows = table.locator('tbody tr')
  await expect(rows).toHaveCount(p.transactions.length)
  for (const [i, tx] of p.transactions.entries()) {
    const row = rows.nth(i)
    await expect(row).toContainText(tx.label)
    await expect(
      row.getByRole('link', { name: shorten(tx.hash, 8, 8) }),
    ).toHaveAttribute('href', txHref(tx.hash))
  }
})

test('the Verified source card agrees with /v1/verify', async ({ page }) => {
  const verify = apiResponse(page, '/v1/verify')
  await visit(page, '/proofs')
  const v = verifySchema.parse(await (await verify).json())
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: v.verified ? 'Verified source' : 'Mismatch found' }),
  ).toBeVisible()
  await expect(
    page.getByText(
      `checked live at ledger ${v.latestLedger.toLocaleString('en-US')}`,
    ),
  ).toBeVisible()
  for (const check of v.checks) {
    const row = page.locator('li').filter({ hasText: check.label })
    await expect(row.first()).toContainText(check.ok ? 'Pass:' : 'Fail:')
  }
  // The verify command block in this card; other cards may also mention the command inline.
  await expect(
    page.locator('code', { hasText: /^\$bun run verify$/ }),
  ).toBeVisible()
  await expect(
    page.locator('code', { hasText: /^\$?bun run reproduce$/ }),
  ).toBeVisible()
})

test('@zk every ZK transaction links to the right explorer URL', async ({
  page,
}) => {
  await visit(page, '/proofs')
  const table = page.getByRole('table', {
    name: 'Recorded ZK fleet transactions',
  })
  await table.scrollIntoViewIfNeeded()
  const rows = table.locator('tbody tr')
  await expect(rows).toHaveCount(recordedZk.transactions.length)
  for (const [i, tx] of recordedZk.transactions.entries()) {
    const row = rows.nth(i)
    await expect(row).toContainText(tx.label)
    const link = row.getByRole('link', { name: shorten(tx.hash, 8, 8) })
    await expect(link).toHaveAttribute('href', txHref(tx.hash))
    await expect(link).toHaveAttribute(
      'href',
      /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/,
    )
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    await expect(link).toHaveAttribute('target', '_blank')
  }
})

test('@zk the ZK fleet card names the claimer, tripwire, recipient and claim', async ({
  page,
}) => {
  await visit(page, '/proofs')
  const r = recordedZk
  await expect(
    page.getByRole('heading', { name: 'Anonymous claims (ZK fleet)' }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: shorten(r.contracts.claimer) }),
  ).toHaveAttribute('href', contractHref(r.contracts.claimer))
  await expect(
    page.getByRole('link', { name: shorten(r.contracts.tripwire) }),
  ).toHaveAttribute('href', contractHref(r.contracts.tripwire))
  await expect(
    page.getByRole('link', { name: shorten(r.zk.recipient) }),
  ).toHaveAttribute('href', accountHref(r.zk.recipient))
  await expect(
    page.getByRole('link', { name: 'Read how anonymous claims work' }),
  ).toHaveAttribute('href', '/zk')
})
