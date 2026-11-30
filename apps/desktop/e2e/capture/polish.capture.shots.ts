/**
 * Premium polish review (docs/design/PREMIUM-POLISH.md): the menu bar, a context menu, the tab menu,
 * the command palette, a tooltip, a dialog and the sidebar on hover, in dark and light at 1440×900.
 *   HOPLINE_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts polish.capture
 */
import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { expect, showSessions, test, treeRow } from '../fixtures'
import { OUT, setTheme, sizeTo } from './narrow'

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(350)
  for (const t of ['dark', 'light'] as const) {
    await setTheme(page, t)
    await page.waitForTimeout(220)
    await page.screenshot({ path: join(OUT, `p-${name}-${t}.png`) })
  }
  await setTheme(page, 'dark')
}

async function closeAll(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
}

test('premium polish surfaces', async ({ hop }) => {
  const { app, page } = hop
  await sizeTo(app, page, 1440, 900)
  await hop.connect('core-sw1')
  await page.keyboard.type('show interfaces status\r')
  await expect.poll(hop.termText).toContain('Gi1/0/2')
  await showSessions(page)

  // Sidebar with a hovered session row.
  await treeRow(page, 'dist-eos1').hover()
  await snap(page, '01-sidebar-hover')

  // Menu bar: File menu open.
  await page.getByRole('menuitem', { name: 'File' }).first().click()
  await snap(page, '02-menubar-file')
  await closeAll(page)

  // Session context menu.
  await treeRow(page, 'dist-eos1').click({ button: 'right' })
  await snap(page, '03-session-context')
  await closeAll(page)

  // Terminal context menu.
  await page.locator('.xterm').first().click({ button: 'right', position: { x: 300, y: 200 } })
  await snap(page, '04-terminal-context')
  await closeAll(page)

  // Tab context menu.
  await page.getByRole('tab', { name: 'core-sw1', exact: true }).click({ button: 'right' })
  await snap(page, '05-tab-context')
  await closeAll(page)

  // Command palette with a query.
  await page.keyboard.press('Control+Shift+K')
  await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
  await page.keyboard.type('split')
  await snap(page, '06-palette')
  await closeAll(page)

  // Settings dialog.
  await page.keyboard.press('Control+Shift+Comma')
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await snap(page, '07-settings')
  await closeAll(page)
})
