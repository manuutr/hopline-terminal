/**
 * Premium tokens review (Batch 1): buttons (enabled and disabled), status dots, a tooltip, a dialog
 * and a menu, in dark, light and high contrast at 1280×800.
 *   NETAIRA_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts premium.capture
 */
import type { Locator, Page } from '@playwright/test'
import { join } from 'node:path'
import { MOD, expect, showSessions, test, treeRow } from '../fixtures'
import { OUT, sizeTo } from './narrow'

const THEMES = ['dark', 'light', 'contrast'] as const

async function theme(page: Page, t: (typeof THEMES)[number]): Promise<void> {
  await page.evaluate((t) => {
    const root = document.documentElement
    root.classList.toggle('dark', t !== 'light')
    root.classList.toggle('contrast', t === 'contrast')
    root.dataset.theme = t
    root.style.colorScheme = t === 'light' ? 'light' : 'dark'
    window.dispatchEvent(new CustomEvent('netaira:theme', { detail: t }))
  }, t)
}

async function snap(page: Page, name: string, clip?: Locator): Promise<void> {
  await page.waitForTimeout(350)
  for (const t of THEMES) {
    await theme(page, t)
    await page.waitForTimeout(220)
    const path = join(OUT, `${name}-${t}.png`)
    if (clip) {
      const box = (await clip.boundingBox())!
      const vp = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      const x = Math.max(0, box.x - 16), y = Math.max(0, box.y - 16)
      await page.screenshot({ path, clip: { x, y, width: Math.min(box.width + 32, vp.w - x), height: Math.min(box.height + 48, vp.h - y) } })
    } else await page.screenshot({ path })
  }
  await theme(page, 'dark')
}

test('premium tokens surfaces', async ({ hop }) => {
  const { app, page } = hop
  await sizeTo(app, page, 1280, 800)
  await hop.connect('core-sw1')
  await showSessions(page)

  // Status dots in the sidebar's open connections, and the tab strip.
  await snap(page, '01-app-connected')

  // Session context menu.
  await treeRow(page, 'dist-eos1').click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await snap(page, '02-menu')
  await page.keyboard.press('Escape')

  // A dialog with a disabled primary button (New session: Add is disabled until a host is typed).
  await page.keyboard.press(`${MOD}+K`)
  await page.keyboard.type('>New session')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog').last()
  await expect(dialog).toBeVisible()
  await snap(page, '03-dialog')
  await page.keyboard.press('Escape')

  // The design page: buttons, disabled variants, inputs, status dots, a tooltip.
  await page.evaluate(() => { location.hash = '#/design' })
  const buttons = page.locator('section', { hasText: 'Buttons' }).first()
  await expect(buttons).toBeVisible()
  const status = page.locator('section', { hasText: 'Status' }).first()
  const inputs = page.locator('section', { hasText: 'Inputs' }).first()
  await buttons.scrollIntoViewIfNeeded()
  await snap(page, '04-buttons', buttons)
  await status.scrollIntoViewIfNeeded()
  await snap(page, '05-status', status)
  await inputs.getByRole('textbox').first().focus()
  await snap(page, '06-input-focus', inputs)
  await buttons.scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: 'New tab' }).hover()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await snap(page, '07-tooltip', buttons)
  await page.mouse.move(0, 0)

  // Batch 1 primitives (only on the new design page): checkbox, disclosure, the disabled reason.
  const controls = page.locator('section', { hasText: 'Motion and controls' }).first()
  if (await controls.count()) {
    await controls.getByRole('button', { name: 'Advanced' }).click()
    await controls.scrollIntoViewIfNeeded()
    await controls.locator('[data-disabled-reason]').hover()
    await expect(page.getByRole('tooltip')).toBeVisible()
    await snap(page, '08-controls', controls)
  }
})
