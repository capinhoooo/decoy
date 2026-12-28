import { expect, test, visit } from './fixtures'

test('an unknown path answers 404 with the not-found page', async ({
  page,
  watch,
}) => {
  watch.allowDocument404(/\/no-such-page/)
  await visit(page, '/no-such-page', 404)
  await expect(
    page.getByRole('heading', { name: 'Nothing here.' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Back home' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('a payload in the path is not echoed into the page', async ({
  page,
  watch,
}) => {
  watch.allowDocument404(/%3Cimg/)
  const dialogs: Array<string> = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  await visit(page, '/%3Cimg%20src=x%20onerror=alert(1)%3E', 404)
  await expect(
    page.getByRole('heading', { name: 'Nothing here.' }),
  ).toBeVisible()
  await expect(page.locator('img[src="x"]')).toHaveCount(0)
  expect(await page.content()).not.toContain('<img src=x onerror')
  expect(dialogs).toEqual([])
})
