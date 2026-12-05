/**
 * Ask Netaira (docs/design/SUMMON.md): the summon bar with its context chips, and the answer in place
 * with the edge presence (listening, thinking mid-run, answered), dark and light, 1440×900; then high
 * contrast, and the light app over a dark terminal theme (the glass goes solid there).
 *   NETAIRA_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts summon.capture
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

test('ask netaira surfaces', async ({ hop }) => {
  const { app, page } = hop
  await sizeTo(app, page, 1440, 900)
  hop.llm.ollama.script.push({
    text: 'BGP to 10.0.0.2 is down because the uplink Gi1/0/2 is **administratively down**. Check it with:\n\n```cli\nshow interfaces GigabitEthernet1/0/2\nshow ip bgp summary\n```',
    // Slow enough to screenshot the run in flight (snap() flips both themes).
    delayMs: 11000
  })
  await page.evaluate(() => window.netaira.settings.update({ aiReadOnly: false }))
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
  await page.locator('.xterm:visible').first().click()
  // Busy output under the bar: the glass has to stay readable over it.
  await page.keyboard.type('show interfaces status\r')
  await expect.poll(hop.termText).toContain('Gi1/0/2')
  await page.keyboard.type('show ip interface brief\r')
  await page.keyboard.type('show ip bgp sumary\r')
  await expect.poll(hop.termText).toMatch(/Invalid input/)

  await page.keyboard.press(`${MOD}+L`)
  const input = page.getByPlaceholder(/Ask about core-sw1/).last()
  await expect(input).toBeFocused()
  await input.fill('why is bgp to 10.0.0.2 down?')
  await snap(page, '01-bar')
  await input.press('Enter')
  await expect(page.locator('[data-summon-edge="thinking"]')).toHaveCount(1)
  await page.waitForTimeout(600)
  await snap(page, '02-thinking')
  // Mid-run under reduced motion (a still ring and orb) and reduced transparency (solid, one accent).
  const cdp = await page.context().newCDPSession(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(OUT, 's-02b-thinking-reduced-motion.png') })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] })
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(OUT, 's-02c-thinking-reduced-transparency.png') })
  await cdp.send('Emulation.setEmulatedMedia', { features: [] })
  await expect(page.getByRole('button', { name: /Insert/ }).first()).toBeVisible({ timeout: 20_000 })
  await snap(page, '03-answer')

  // High contrast: one solid accent, no glass, no glow.
  await page.evaluate(() => document.documentElement.classList.add('contrast'))
  await page.waitForTimeout(220)
  await page.screenshot({ path: join(OUT, 's-04-answer-contrast.png') })
  await page.evaluate(() => document.documentElement.classList.remove('contrast'))

  // A light app over a dark terminal theme: the glass goes solid rather than grey.
  await page.evaluate(() => window.netaira.settings.update({ termTheme: 'midnight' }))
  await page.reload()
  await setTheme(page, 'light')
  await hop.connect('core-sw1')
  await page.keyboard.type('show ip interface brief\r')
  await expect.poll(hop.termText).toContain('Loopback0')
  await page.keyboard.press(`${MOD}+L`)
  await page.getByPlaceholder(/Ask about core-sw1/).last().fill('which interfaces are down?')
  await expect(page.locator('section[data-summon="open"].ai-glass-solid')).toHaveCount(1)
  await page.waitForTimeout(600)
  await page.screenshot({ path: join(OUT, 's-05-light-over-dark-terminal.png') })
})
