import { expect, hydrated, test, visit } from './fixtures'

// The six steps of "How a hunter claims", as docs/zk-anonymous-claims.md gives them.
const commands = [
  'bun run zk:claim note path/to/exploit.wasm',
  'bun run zk:claim commit',
  'bun run zk:claim announce',
  'stellar contract upload --wasm path/to/exploit.wasm --network testnet',
  'bun run zk:claim deploy',
  'bun run zk:claim claim <recipient>',
  'bun run zk:claim claim <recipient> --send',
]

test('@zk every command has a Copy button that puts that exact text on the clipboard', async ({
  page,
}) => {
  await visit(page, '/zk')
  await hydrated(page, 'button[aria-label^="Copy command"]')
  const buttons = page.getByRole('button', { name: /^Copy command: / })
  await expect(buttons).toHaveCount(commands.length)

  for (const [i, command] of commands.entries()) {
    const button = buttons.nth(i)
    await expect(button).toHaveAccessibleName(`Copy command: ${command}`)
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await expect(button).toHaveText('Copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      command,
    )
    await expect(button).toHaveText('Copy')
  }
})
