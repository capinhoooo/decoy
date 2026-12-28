import { fleetSchema, proofsSchema } from './api'
import {
  apiResponse,
  contractHref,
  expect,
  shorten,
  test,
  txHref,
  visit,
} from './fixtures'

test('/lp shows every pool from /v1/fleet and the recorded withdraw', async ({
  page,
}) => {
  const fleet = apiResponse(page, '/v1/fleet')
  const proofs = apiResponse(page, '/v1/proofs')
  await visit(page, '/lp')
  const f = fleetSchema.parse(await (await fleet).json())
  const p = proofsSchema.parse(await (await proofs).json())

  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'exit stays open',
  )
  await expect(page.getByText('#1000 EnforcedPause').first()).toBeVisible()
  // The live API answered, so the RPC-fallback chip must not show.
  await expect(page.getByText('live from RPC (backend offline)')).toHaveCount(0)

  for (const pool of f.pools) {
    await expect(
      page.getByText(`Pool ${pool.index}: withdraw is always open.`),
    ).toBeVisible()
    await expect(
      page.getByRole('link', { name: shorten(pool.address) }),
    ).toHaveAttribute('href', contractHref(pool.address))
  }

  const withdraw = p.transactions.find(
    (t) => t.label === 'LP withdraw (frozen pool)',
  )
  if (withdraw) {
    await expect(
      page.getByRole('link', { name: shorten(withdraw.hash, 8, 8) }),
    ).toHaveAttribute('href', txHref(withdraw.hash))
    await expect(
      page.getByText(`Ledger ${withdraw.ledger.toLocaleString('en-US')}`),
    ).toBeVisible()
  } else {
    await expect(
      page.getByText('Not recorded in this proofs file.').first(),
    ).toBeVisible()
  }
})
