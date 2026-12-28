import { expect, test, visit } from './fixtures'
import { horizontalOverflow } from './layout'
import { routes } from './routes'

for (const route of routes) {
  test.describe(route.path === '/zk' ? '@zk /zk' : route.path, () => {
    test('loads with no errors, one h1 and no horizontal overflow', async ({
      page,
      watch,
    }) => {
      await visit(page, route.path)
      await expect(page).toHaveTitle(route.title)
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
      await expect(page.getByRole('contentinfo')).toBeVisible()

      // Let the first round of API reads finish so their failures are caught.
      await page.waitForLoadState('networkidle')

      const o = await horizontalOverflow(page)
      expect(o.scrollWidth, 'document scrollWidth').toBeLessThanOrEqual(
        o.viewport,
      )
      expect(o.bodyScrollWidth, 'body scrollWidth').toBeLessThanOrEqual(
        o.viewport,
      )
      expect(o.offenders).toEqual([])
      expect(watch.problems).toEqual([])
    })
  })
}
