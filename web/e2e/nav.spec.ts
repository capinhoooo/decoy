import { expect, hydrated, test, visit } from './fixtures'
import { navItems } from './routes'
import type { Page } from '@playwright/test'

/** Desktop shows the pill nav; below 1024px the menu button opens a list. */
async function navFor(page: Page, mobile: boolean) {
  if (!mobile) return page.getByRole('navigation', { name: 'Primary' })
  await hydrated(page, 'button[aria-controls="mobile-menu"]')
  await page.getByRole('button', { name: 'Open menu' }).click()
  return page.getByRole('navigation', { name: 'Mobile' })
}

test('header nav reaches every page, ZK included', async ({
  page,
  isMobile,
}) => {
  await visit(page, '/')
  for (const item of navItems) {
    const nav = await navFor(page, isMobile)
    await nav.getByRole('link', { name: item.label, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`${item.path}$`))
    await expect(page).toHaveTitle(item.title)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  }
})

test('the logo goes home', async ({ page }) => {
  await visit(page, '/zk')
  await page.getByRole('link', { name: 'Decoy home' }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page).toHaveTitle('Decoy: the hack is the off switch')
})

test('the active page is marked in the desktop nav', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the pill nav only exists on desktop')
  await visit(page, '/zk')
  const nav = page.getByRole('navigation', { name: 'Primary' })
  await expect(
    nav.getByRole('link', { name: 'ZK', exact: true }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(
    nav.getByRole('link', { name: 'Fleet', exact: true }),
  ).not.toHaveAttribute('aria-current', 'page')
})

test('only one nav variant shows per viewport', async ({ page, isMobile }) => {
  await visit(page, '/')
  const primary = page.getByRole('navigation', { name: 'Primary' })
  const menu = page.getByRole('button', { name: 'Open menu' })
  if (isMobile) {
    await expect(primary).toBeHidden()
    await expect(menu).toBeVisible()
  } else {
    await expect(primary).toBeVisible()
    await expect(menu).toBeHidden()
  }
})

test('the mobile menu closes on Escape and after a link', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'the menu button only exists on mobile')
  await visit(page, '/')
  const nav = await navFor(page, true)
  await expect(nav).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(nav).toBeHidden()
  const again = await navFor(page, true)
  await again.getByRole('link', { name: 'Proofs', exact: true }).click()
  await expect(page).toHaveURL(/\/proofs$/)
  await expect(page.getByRole('navigation', { name: 'Mobile' })).toBeHidden()
})
