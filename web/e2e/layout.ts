import type { Locator, Page } from '@playwright/test'

/** Text elements that stick out of the viewport and are not inside a scroll container. */
export function horizontalOverflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX
        if (o === 'auto' || o === 'scroll') return true
      }
      return false
    }
    const offenders: Array<string> = []
    for (const el of document.body.querySelectorAll('*')) {
      const own = Array.from(el.childNodes).some(
        (n) =>
          n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
      )
      if (!own || el.closest('svg, [aria-hidden="true"]') || inScroller(el))
        continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.right > vw + 1 || r.left < -1) {
        offenders.push(
          `${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 40)}" ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}`,
        )
      }
    }
    return {
      viewport: vw,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      offenders,
    }
  })
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Value cell that follows a label in a dt/dd pair. */
export const kv = (scope: Locator | Page, label: string) =>
  scope
    .locator('dt', { hasText: new RegExp(`^${escapeRe(label)}$`) })
    .locator('xpath=following-sibling::dd[1]')
