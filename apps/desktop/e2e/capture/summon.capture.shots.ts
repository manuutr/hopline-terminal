/**
 * Ask Hopline (docs/design/SUMMON.md): the summon bar with its context chips, and the answer in place
 * with the edge presence, dark and light, 1440×900.
 *   HOPLINE_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts summon.capture
 */
import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { expect, MOD, test } from '../fixtures'
import { OUT, setTheme, sizeTo } from './narrow'

async function snap(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(400)
  for (const t of ['dark', 'light'] as const) {
    await setTheme(page, t)
    await page.waitForTimeout(220)
    await page.screenshot({ path: join(OUT, `s-${name}-${t}.png`) })
  }
  await setTheme(page, 'dark')
}

test('ask hopline surfaces', async ({ hop }) => {
  const { app, page } = hop
  await sizeTo(app, page, 1440, 900)
  hop.llm.ollama.script.push({
    text: 'BGP to 10.0.0.2 is down because the uplink Gi1/0/2 is **administratively down**. Check it with:\n\n```cli\nshow interfaces GigabitEthernet1/0/2\nshow ip bgp summary\n```'
  })
  await page.evaluate(() => window.hopline.settings.update({ aiReadOnly: false }))
  await page.reload()
  await hop.connect('core-sw1')
  // Connect the local model through the panel, then close it: the summon bar works with it closed.
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByPlaceholder(/Ask about core-sw1/)).toBeVisible()
  await page.keyboard.press(`${MOD}+I`)
  await page.locator('.xterm').first().click()
  await page.keyboard.type('show ip bgp sumary\r')
  await expect.poll(hop.termText).toMatch(/Invalid input/)

  await page.keyboard.press(`${MOD}+L`)
  const input = page.getByPlaceholder(/Ask about core-sw1/).last()
  await expect(input).toBeFocused()
  await input.fill('why is bgp to 10.0.0.2 down?')
  await snap(page, '01-bar')
  await input.press('Enter')
  await expect(page.getByRole('button', { name: /Insert/ }).first()).toBeVisible({ timeout: 20_000 })
  await snap(page, '02-answer')
})
