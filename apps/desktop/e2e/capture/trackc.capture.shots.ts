/**
 * Track C after-screenshots (ui-polish): the status bar, the Session popover, the read-only switch,
 * the palette, the cheat sheet and each first-run step, plus the onboarding recording's frames.
 *   cd apps/desktop && npx playwright test -c e2e/capture/playwright.capture.config.ts trackc
 * Writes docs/ui-polish/after/trackC-*.png and frames to $NETAIRA_FRAMES (when set).
 */
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, launchNetaira, MOD, sizeWindow, test } from '../fixtures'

const OUT = join(__dirname, '../../../../docs/ui-polish/after')

async function shot(page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, `trackC-${name}.png`), ...(clip ? { clip } : {}) })
}

const bottom = async (page: Page, h = 40) => {
  const { w, H } = await page.evaluate(() => ({ w: innerWidth, H: innerHeight }))
  return { x: 0, y: H - h, width: w, height: h }
}

test('status bar, Session popover, read-only, palette, cheat sheet', async ({ hop }) => {
  const { app, page } = hop
  mkdirSync(OUT, { recursive: true })
  await page.evaluate((url) => window.netaira.settings.update({ aiProvider: 'ollama', ollamaEndpoint: url, ollamaModel: 'qwen3:8b' }), hop.llm.ollama.url)
  await page.reload()
  await hop.connect('core-sw1')
  await page.keyboard.type('show interfaces status\r', { delay: 15 })
  await expect.poll(hop.termText).toContain('Duplex')
  for (const c of ['show clock', 'show version | include uptime', 'show ip interface brief']) {
    await page.keyboard.type(c + '\r', { delay: 15 })
    await page.waitForTimeout(500)
  }
  await page.waitForTimeout(1500)
  await shot(page, 'statusbar-wide', await bottom(page))
  await shot(page, 'main-wide')

  // The Session popover.
  await page.getByTestId('session-item').click()
  await expect(page.getByRole('dialog', { name: /^Session details/ })).toBeVisible()
  await shot(page, 'session-popover', { x: 760, y: 620, width: 680, height: 280 })
  await page.keyboard.press('Escape')

  // Configuration mode: CFG stays in the bar.
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('configure terminal\r', { delay: 15 })
  await expect.poll(hop.termText).toMatch(/\(config\)#\s*$/)
  await expect(page.locator('[data-cfg-badge]')).toBeVisible()
  await shot(page, 'statusbar-config', await bottom(page))
  await page.keyboard.type('end\r', { delay: 15 })

  // The read-only switch and its confirm.
  const ro = page.getByTestId('read-only-status')
  await ro.click()
  await expect(page.getByTestId('read-only-confirm')).toBeVisible()
  await shot(page, 'readonly-confirm', { x: 940, y: 700, width: 500, height: 200 })
  await page.getByTestId('read-only-confirm').getByRole('button', { name: 'Allow changes' }).click()
  await page.mouse.move(10, 10)
  await shot(page, 'readonly-changes-allowed', await bottom(page))
  await ro.click()
  await page.mouse.move(10, 10)
  // Let the "read-only again" toast time out before the next shots.
  await page.waitForTimeout(5000)

  // Narrow: the state items keep their words; only the view buttons become icons.
  await sizeWindow(app, page, 900, 640)
  await page.waitForTimeout(400)
  await shot(page, 'statusbar-narrow', await bottom(page))
  await sizeWindow(app, page, 1440, 900)
  await page.waitForTimeout(400)

  // The palette: empty, a device query, Ask Aira.
  await page.keyboard.press(`${MOD}+K`)
  const input = page.getByRole('combobox', { name: 'Command palette' })
  await expect(input).toBeFocused()
  await page.waitForTimeout(400)
  await shot(page, 'palette-empty')
  await input.fill('dist')
  await shot(page, 'palette-device')
  await input.fill('why is the bgp neighbor flapping')
  await shot(page, 'palette-ask-aira')
  await input.fill('>qqqzzz')
  await shot(page, 'palette-no-results')
  await page.keyboard.press('Escape')

  // The cheat sheet, from ? with nothing focused.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('?')
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await expect(sheet).toBeVisible()
  await shot(page, 'cheat-sheet')
  await sheet.getByLabel('Filter shortcuts').fill('zoom')
  await shot(page, 'cheat-sheet-search')
  await page.keyboard.press('Escape')
})

test('first run: three steps, and Meet Aira at the foot of the sidebar', async () => {
  mkdirSync(OUT, { recursive: true })
  const frames = process.env['NETAIRA_FRAMES']
  if (frames) (rmSync(frames, { recursive: true, force: true }), mkdirSync(frames, { recursive: true }))
  const { app, page, dir } = await launchNetaira({ env: { NETAIRA_E2E_FIRST_RUN: '1' } })
  let n = 0
  /** A recording frame (the window at half size keeps the file small). */
  const frame = async (count = 1) => {
    if (!frames) return
    for (let i = 0; i < count; i++) await page.screenshot({ path: join(frames, `f${String(n++).padStart(4, '0')}.png`), scale: 'css' })
  }
  try {
    const steps = page.locator('[data-first-run]')
    await expect(steps).toContainText('Step 1 of 3')
    await page.waitForTimeout(400)
    await shot(page, 'onboarding-1-privacy')
    await frame(6)
    await steps.getByTestId('privacy-continue').click()
    await expect(steps).toContainText('Step 2 of 3')
    await frame(2)
    await shot(page, 'onboarding-2-connect')
    await frame(6)
    await steps.getByRole('button', { name: 'Skip', exact: true }).click()
    await expect(steps).toContainText('Step 3 of 3')
    await frame(2)
    await shot(page, 'onboarding-3-meet-aira')
    await frame(6)
    // Back to Connect, then the lab: Meet Aira follows beside the terminal.
    await steps.getByRole('button', { name: 'Step 2: Connect to a device' }).click()
    await frame(3)
    await steps.getByRole('button', { name: 'Connect to core-sw1' }).click()
    const pw = page.locator('[role=dialog] input[type=password]')
    const meet = page.getByRole('region', { name: 'Meet Aira' })
    await expect.poll(async () => (await pw.isVisible()) || (await meet.isVisible()), { timeout: 30_000 }).toBe(true)
    if (await pw.isVisible()) {
      await pw.fill('admin')
      await pw.press('Enter')
    }
    await expect(meet).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(600)
    await frame(4)
    await shot(page, 'onboarding-3-meet-aira-card')
    await frame(8)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
