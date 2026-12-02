/**
 * Liveness and inline AI review (docs/design/LIVENESS-AI.md): the error chip, the selection chip,
 * the status bar vitals, and the assistant's run in flight (orb, rail) and its answer summary, dark and light, 1440×900.
 *   NETAIRA_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts liveness.capture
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
    await page.screenshot({ path: join(OUT, `l-${name}-${t}.png`) })
  }
  await setTheme(page, 'dark')
}

test('liveness and inline AI surfaces', async ({ hop }) => {
  const { app, page } = hop
  await sizeTo(app, page, 1440, 900)
  hop.llm.ollama.script.push(
    { tools: [{ name: 'run_show_command', arguments: { command: 'show ip interface brief', reason: 'check the uplink' } }] },
    // Slow enough to see the run in flight: the step row, the live orb and the rail at the wheel.
    { text: 'Gi1/0/2, the uplink to isp-r2, is **administratively down**. The rest of the interfaces are up.', delayMs: 7000 }
  )
  await page.evaluate(() => window.netaira.settings.update({ aiReadOnly: false }))
  await page.reload()
  await hop.connect('core-sw1')
  await page.keyboard.type('show interfaces status\r')
  await expect.poll(hop.termText).toContain('Gi1/0/2')

  // A typo: the error chip on the rejected command.
  await page.keyboard.type('show ip bgp sumary\r')
  await expect.poll(hop.termText).toMatch(/Invalid input|Incomplete|Unknown/)
  await page.waitForTimeout(2200)
  await snap(page, '01-error-chip')

  // Selected output: the selection chip.
  // The interface table: drag across four of its lines (the WebGL renderer has no row elements).
  const screen = await page.locator('.xterm-screen').first().boundingBox()
  if (screen) {
    await page.mouse.move(screen.x + 2, screen.y + 150)
    await page.mouse.down()
    await page.mouse.move(screen.x + 590, screen.y + 230, { steps: 8 })
    await page.mouse.up()
    await page.waitForTimeout(700)
    await snap(page, '02-selection-chip')
  }
  await page.keyboard.press('Escape')

  // The assistant: connect the local model, ask, and show the step timeline and summary.
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  await composer.fill('Is the uplink to isp-r2 up?')
  await composer.press('Enter')
  await expect(page.locator('[data-agent-rail]')).toHaveCount(1, { timeout: 10_000 })
  await snap(page, '03-assistant-running')
  await expect(page.getByTestId('ai-run-summary')).toBeVisible({ timeout: 20_000 })
  await snap(page, '04-assistant-steps')
})
