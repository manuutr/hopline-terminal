import { treeRow, expect, showSessions, test } from './fixtures'

test('connection details, address copy and clearing an empty search', async ({ hop }) => {
  const { page } = hop
  await hop.connect('core-sw1')
  // G9: one Session item holds the mode, uptime and round trip, with the connection steps.
  await page.getByRole('button', { name: 'Session details, core-sw1' }).click()
  const pop = page.getByRole('dialog', { name: 'Session details, core-sw1' })
  await expect(pop).toContainText('Authenticated')
  await expect(pop).toContainText('UTF-8')
  await expect(pop.locator('[data-session-row=mode]')).toContainText('Privileged exec')
  await expect(pop.locator('[data-session-row=uptime]')).toContainText(/under a minute|\d+ min/)
  await expect(pop.locator('[data-session-row=rtt]')).toContainText('Round trip')
  await page.keyboard.press('Escape')
  await expect(pop).toHaveCount(0)
  // The device leads; the address is in the name and the tooltip, and a click still copies it.
  const copy = page.getByRole('button', { name: /, copy address / })
  await expect(copy).toHaveText('core-sw1')
  const address = (await copy.getAttribute('aria-label'))!.replace(/^.*, copy address /, '')
  expect(address).toMatch(/^admin@127\.0\.0\.1:\d+$/)
  // No always-on shortcut hint in the bar any more.
  await expect(page.locator('.status-bar')).not.toContainText('commands')
  await copy.click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __netairaTest: { clipboard: { get(): string } } }).__netairaTest.clipboard.get())).toBe(address)
  await showSessions(page)
  await page.getByPlaceholder('Search', { exact: true }).fill('missing-device')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(treeRow(page, 'core-sw1').first()).toBeVisible()
})
