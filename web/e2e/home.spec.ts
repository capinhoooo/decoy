import { alertsSchema, proofsSchema, statusSchema } from './api'
import { kv } from './layout'
import {
  apiResponse,
  contractHref,
  expect,
  shorten,
  test,
  txHref,
  visit,
} from './fixtures'
import { readmeTestCounts, recordedZk } from './recorded'

test('home shows the hero, the three sections and the CTA', async ({
  page,
}) => {
  await visit(page, '/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    'The hack is the off switch.',
  )
  await expect(page.getByText('Live on Stellar testnet')).toBeVisible()
  for (const name of [
    'One exploit, whole fleet frozen',
    'Built for whitehats and agents',
    'Patched by the Registry',
  ]) {
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: new RegExp(name.replace(/ /g, '\\s+')),
      }),
    ).toBeAttached()
  }
  await expect(
    page.getByRole('link', { name: 'See the live fleet' }),
  ).toHaveAttribute('href', '/fleet')
  await expect(
    page.getByRole('link', { name: 'How it works' }),
  ).toHaveAttribute('href', '/timeline')
  await expect(
    page.getByRole('link', { name: 'Hunter guide' }),
  ).toHaveAttribute('href', '/hunt')
  await expect(
    page.getByRole('link', { name: 'Read the proofs' }).first(),
  ).toHaveAttribute('href', '/proofs')
})

test('the proof strip matches the API', async ({ page }) => {
  const status = apiResponse(page, '/v1/status')
  const proofs = apiResponse(page, '/v1/proofs')
  await visit(page, '/')
  const s = statusSchema.parse(await (await status).json())
  const p = proofsSchema.parse(await (await proofs).json())

  const strip = page.getByRole('region', { name: 'Every claim is on chain.' })
  await strip.scrollIntoViewIfNeeded()
  await expect(
    strip.getByText(s.status.state === 'armed' ? 'Armed' : 'Frozen', {
      exact: true,
    }),
  ).toBeVisible()
  await expect(strip.getByText(`${s.versions.length} pools`)).toBeVisible()
  await expect(
    strip.getByRole('link', { name: shorten(s.tripwire) }),
  ).toHaveAttribute('href', contractHref(s.tripwire))
  await expect(
    strip.getByRole('link', { name: shorten(p.demo.claimTx, 8, 8) }),
  ).toHaveAttribute('href', txHref(p.demo.claimTx))
})

test('the test counts on the strip are the ones the README claims', async ({
  page,
}) => {
  await visit(page, '/')
  const strip = page.getByRole('region', { name: 'Every claim is on chain.' })
  await strip.scrollIntoViewIfNeeded()
  await expect(kv(strip, 'Tests')).toHaveText(readmeTestCounts)
})

test('the strip shows the latest critical alert when the API has one', async ({
  page,
}) => {
  const alerts = apiResponse(page, '/v1/alerts')
  await visit(page, '/')
  const a = alertsSchema.parse(await (await alerts).json())
  const critical = a.alerts.find((x) => x.severity === 'critical')
  const strip = page.getByRole('region', { name: 'Every claim is on chain.' })
  await strip.scrollIntoViewIfNeeded()
  const tile = strip.getByText(/^Latest critical alert, ledger/)
  if (critical) {
    await expect(tile).toHaveText(
      `Latest critical alert, ledger ${critical.ledger.toLocaleString('en-US')}`,
    )
  } else {
    await expect(tile).toHaveCount(0)
  }
})

test('the ZK teaser links the recorded claim', async ({ page }) => {
  await visit(page, '/')
  const teaser = page.getByRole('region', { name: 'Claim without a name.' })
  await teaser.scrollIntoViewIfNeeded()
  await expect(
    teaser.getByRole('link', { name: 'How anonymous claims work' }),
  ).toHaveAttribute('href', '/zk')
  await expect(
    teaser.getByRole('link', { name: shorten(recordedZk.zk.claimTx, 8, 8) }),
  ).toHaveAttribute('href', txHref(recordedZk.zk.claimTx))
})
