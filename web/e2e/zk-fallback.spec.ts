import { API_ORIGIN } from './env'
import {
  accountHref,
  contractHref,
  expect,
  hydrated,
  shorten,
  test,
  txHref,
  visit,
} from './fixtures'
import { kv } from './layout'
import { recordedZk } from './recorded'

// The only blocking here is an aborted network call to the API, so everything else is real.

test('@zk with the API unreachable /zk serves the recorded proof and says so', async ({
  page,
  watch,
}) => {
  watch.allowBlockedApi()
  await page.route(`${API_ORIGIN}/**`, (route) => route.abort())
  await visit(page, '/zk')

  // The recorded copy also renders before the read fails, so wait for the stated reason.
  await expect(
    page.getByText(
      'The API did not answer. Showing the run recorded in proofs/zk.json.',
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('status').filter({ hasText: 'From recorded proof' }).first(),
  ).toBeVisible()
  await expect(page.getByText('Live from the API')).toHaveCount(0)

  const r = recordedZk
  for (const id of [
    r.contracts.claimer,
    r.contracts.tripwire,
    r.contracts.decoy,
    ...r.contracts.production,
  ]) {
    await expect(
      page.getByRole('link', { name: shorten(id) }).first(),
    ).toHaveAttribute('href', contractHref(id))
  }
  await expect(kv(page, 'Status')).toContainText('Frozen')
  await expect(kv(page, 'Status')).toContainText('Claimed')
  await expect(kv(page, 'Pool versions')).toHaveText(
    Array(1 + r.contracts.production.length)
      .fill('99')
      .join(', '),
  )

  const commits = r.transactions.filter((t) =>
    t.label.startsWith('commit'),
  ).length
  const events = page.getByRole('table', {
    name: 'ZK claimer events, oldest first',
  })
  await expect(events.locator('tbody tr')).toHaveCount(commits + 2)
  const claims = page.getByRole('table', { name: 'Anonymous claims' })
  await expect(claims.locator('tbody tr')).toHaveCount(1)
  await expect(
    claims.getByRole('link', { name: shorten(r.zk.recipient) }),
  ).toHaveAttribute('href', accountHref(r.zk.recipient))
  await expect(
    claims.getByRole('link', { name: shorten(r.zk.claimTx, 8, 8) }),
  ).toHaveAttribute('href', txHref(r.zk.claimTx))
})

test('@zk offline, the recorded nullifier still checks as Spent and an unknown one cannot be answered', async ({
  page,
  watch,
}) => {
  watch.allowBlockedApi()
  await page.route(`${API_ORIGIN}/**`, (route) => route.abort())
  await visit(page, '/zk')
  await hydrated(page, '#nullifier')
  const section = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Check a nullifier' }) })
  const field = section.getByLabel('Nullifier hash (64 hex characters)')

  await field.fill(recordedZk.zk.nullifierHash)
  await section.getByRole('button', { name: 'Check' }).click()
  await expect(section.getByText('Spent', { exact: true })).toBeVisible()
  await expect(section.getByText('From recorded proof')).toBeVisible()

  await field.fill('0'.repeat(63) + '1')
  await section.getByRole('button', { name: 'Check' }).click()
  await expect(section.getByRole('alert')).toHaveText(
    'Could not reach the API, so this hash cannot be checked right now.',
  )
  await expect(section.getByText('Not spent', { exact: true })).toHaveCount(0)
})
