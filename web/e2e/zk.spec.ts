import { zkSchema } from './api'
import {
  accountHref,
  addressHref,
  apiResponse,
  contractHref,
  expect,
  shorten,
  test,
  txHref,
  visit,
} from './fixtures'
import { kv } from './layout'
import { API_URL } from './env'

// Tests tagged @zk need an API that serves /v1/zk. A backend deployed before ZK shipped
// answers 404 there, and these tests fail on purpose until it is redeployed.

const ZK_PATH = '/v1/zk'

async function load(page: Parameters<typeof visit>[0]) {
  const zk = apiResponse(page, ZK_PATH)
  await visit(page, '/zk')
  const res = await zk
  expect(
    res.status(),
    `GET ${ZK_PATH} at ${API_URL}; the backend needs the ZK release`,
  ).toBe(200)
  const view = zkSchema.parse(await res.json())
  const chip = page.getByRole('status').filter({ hasText: 'Live from the API' })
  await expect(chip.first()).toBeVisible()
  return view
}

test('@zk the API serves /v1/zk', async ({ request }) => {
  const res = await request.get(new URL(ZK_PATH, API_URL).toString())
  expect(
    res.status(),
    `GET ${ZK_PATH} at ${API_URL}; the backend needs the ZK release`,
  ).toBe(200)
  const body = zkSchema.parse(await res.json())
  expect(body.network).toBe('testnet')
})

test('@zk the page says it is live and shows the fleet state from /v1/zk', async ({
  page,
}) => {
  const v = await load(page)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('claims')
  await expect(page.getByText('Beta, no third-party audit')).toBeVisible()
  await expect(
    page.getByRole('main').getByText(`Stellar ${v.network}`),
  ).toBeVisible()

  const contracts = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Fleet state' }) })
  for (const id of [v.claimer, v.tripwire, v.decoy, ...v.production]) {
    await expect(
      contracts.getByRole('link', { name: shorten(id) }).first(),
    ).toHaveAttribute('href', contractHref(id))
  }
  await expect(
    page.getByRole('link', { name: shorten(v.claimer) }).first(),
  ).toHaveAttribute('href', contractHref(v.claimer))

  await expect(kv(page, 'Pool versions')).toHaveText(v.versions.join(', '))
  await expect(kv(page, 'Notes committed')).toHaveText(String(v.tree.nextIndex))
  await expect(kv(page, 'Tree depth')).toHaveText(String(v.tree.depth))
  if (v.tree.latestRoot)
    await expect(kv(page, 'Latest root')).toHaveText(
      shorten(v.tree.latestRoot, 8, 8),
    )

  await expect(kv(page, 'Status')).toContainText(v.status.state)
  if (v.status.reason)
    await expect(kv(page, 'Status')).toContainText(v.status.reason)
  if (v.status.by) {
    await expect(
      kv(
        page,
        v.status.reason === 'Claimed' ? 'Claimed by' : 'Set by',
      ).getByRole('link'),
    ).toHaveAttribute('href', addressHref(v.status.by))
  }
  if (v.status.ledger !== null)
    await expect(kv(page, 'At ledger')).toHaveText(
      v.status.ledger.toLocaleString('en-US'),
    )
})

test('@zk events and claims tables list what the API holds', async ({
  page,
}) => {
  const v = await load(page)

  const events = page.getByRole('table', {
    name: 'ZK claimer events, oldest first',
  })
  const sorted = [...v.events].sort((a, b) => a.ledger - b.ledger)
  await expect(events.locator('tbody tr')).toHaveCount(sorted.length)
  for (const [i, e] of sorted.entries()) {
    const row = events.locator('tbody tr').nth(i)
    await expect(row).toContainText(e.ledger.toLocaleString('en-US'))
    await expect(
      row.getByRole('link', { name: shorten(e.txHash, 8, 8) }),
    ).toHaveAttribute('href', txHref(e.txHash))
  }

  const claims = page.getByRole('table', { name: 'Anonymous claims' })
  await expect(claims.locator('tbody tr')).toHaveCount(v.claims.length)
  for (const [i, c] of v.claims.entries()) {
    const row = claims.locator('tbody tr').nth(i)
    await expect(
      row.getByRole('link', { name: shorten(c.recipient) }),
    ).toHaveAttribute('href', accountHref(c.recipient))
    await expect(row).toContainText(shorten(c.nullifierHash, 8, 8))
    await expect(row).toContainText(c.spent ? 'Spent' : 'Unspent')
    await expect(
      row.getByRole('link', { name: shorten(c.txHash, 8, 8) }),
    ).toHaveAttribute('href', txHref(c.txHash))
  }
})

test('@zk the claim transaction meter shows the API instruction count', async ({
  page,
}) => {
  const v = await load(page)
  const meter = page.getByRole('meter', { name: 'CPU instructions' })
  await expect(meter).toHaveAttribute(
    'aria-valuemax',
    String(v.limits.instructionLimit),
  )
  await expect(meter).toHaveAttribute(
    'aria-valuenow',
    String(v.limits.claimInstructions ?? 0),
  )
  if (v.limits.claimInstructions !== null) {
    const millions = (n: number) => `${(n / 1_000_000).toFixed(1)}M`
    await expect(
      page.getByText(
        `${millions(v.limits.claimInstructions)} of ${millions(v.limits.instructionLimit)}`,
      ),
    ).toBeVisible()
  }
})
