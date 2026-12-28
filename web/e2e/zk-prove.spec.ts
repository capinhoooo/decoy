import { expect, hydrated, test, visit } from './fixtures'

// A real proof in the page: the prover worker, the self-hosted Wasm and SRS and the production
// CSP, with nothing mocked. The fixture claim is the claimer's own sample, so no network is needed.

test('the prover worker makes and verifies a 7,616 byte proof in the browser', async ({
  page,
  watch,
}) => {
  test.setTimeout(120_000)
  // The proof needs no API; an older API without /v1/zk only makes the page fall back.
  watch.allow(/404.*\/v1\/zk/)
  await visit(page, '/zk/claim')
  await hydrated(page, '#step-prove button')
  await page.getByRole('button', { name: 'Test the prover' }).click()
  await expect(page.getByTestId('selftest')).toContainText(
    /a 7,616 byte proof, made in \d+ ms and verified/,
    { timeout: 90_000 },
  )
  // Everything it loaded came from this origin.
  expect([...watch.origins].filter((o) => /aztec|crs/.test(o))).toEqual([])
})
