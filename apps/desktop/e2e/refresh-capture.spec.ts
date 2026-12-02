import type { Page } from '@playwright/test'
import { MOD, expect, sizeWindow, test, type Netaira } from './fixtures'

/**
 * Manual evidence for layout and visual passes (skipped in the normal suite). Set NETAIRA_REFRESH_SHOTS
 * to a directory and NETAIRA_REFRESH_TAG to a prefix (before / after). For dark, light and high
 * contrast it saves the empty launcher, the main view (terminal + assistant, a background approval in
 * the status bar) and the status bar alone at 1440×900 and 1100×700, the main view at 900×640 and the
 * workspace chat at 1440×900, and writes the terminal's cols × rows to <tag>-<theme>-grid.json.
 */
const DIR = process.env['NETAIRA_REFRESH_SHOTS']
const TAG = process.env['NETAIRA_REFRESH_TAG'] ?? 'shot'
const SIZES = [[1440, 900], [1100, 700]] as const

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
}

for (const theme of ['dark', 'light', 'contrast'] as const) {
  test(`visual capture: ${theme}`, async ({ hop }: { hop: Netaira }) => {
    test.skip(!DIR)
    test.setTimeout(120_000)
    const { page, app } = hop
    await page.evaluate((theme) => window.netaira.settings.update({ theme, aiReadOnly: false }), theme)
    await page.reload()
    await page.waitForSelector('text=Lab (simulator)')
    const name = (what: string, w: number, h: number) => `${DIR}/${TAG}-${theme}-${what}-${w}x${h}.png`

    for (const [w, h] of SIZES) {
      await sizeWindow(app, page, w, h)
      await settle(page)
      await page.screenshot({ path: name('launcher', w, h) })
    }

    // A proposal waiting on core-sw1, then dist-eos1 in front: "1 needs you".
    hop.llm.ollama.script.push({
      tools: [{ name: 'propose_config_change', arguments: { commands: ['interface Gi1/0/2', 'description E2E-INBOX'], rationale: 'label the port', rollback: ['interface Gi1/0/2', 'no description'], verify: [{ command: 'show running-config interface Gi1/0/2', expect: 'description E2E-INBOX' }] } }]
    })
    await sizeWindow(app, page, 1440, 900)
    await hop.connect('core-sw1')
    await page.keyboard.press(`${MOD}+I`)
    const setup = page.getByRole('form', { name: 'Connect a model' })
    await setup.getByRole('radio', { name: 'Ollama' }).click()
    await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
    await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
    await setup.getByRole('button', { name: 'Connect' }).click()
    const composer = page.getByPlaceholder(/Ask about core-sw1/)
    await composer.fill('label Gi1/0/2')
    await composer.press('Enter')
    await expect(page.locator('[data-proposal="config"]')).toBeVisible()
    await hop.connect('dist-eos1')
    await expect(page.getByTestId('activity-status')).toHaveText(/1 needs you/)
    await page.keyboard.type('show version')
    await page.keyboard.press('Enter')
    await expect.poll(hop.termText).toContain('Arista')

    const grid: Record<string, unknown> = {}
    for (const [w, h] of SIZES) {
      await sizeWindow(app, page, w, h)
      await settle(page)
      grid[`${w}x${h}`] = await page.evaluate(() => {
        const t = (window as unknown as { __netairaTest: { options: () => { cols: number; rows: number } | null } }).__netairaTest.options()
        return t && { cols: t.cols, rows: t.rows }
      })
      await page.screenshot({ path: name('main', w, h) })
      await page.locator('footer[data-statusbar]').screenshot({ path: name('statusbar', w, h) })
    }
    // Narrow window: the assistant header, pills and attach row at their tightest.
    await sizeWindow(app, page, 900, 640)
    await settle(page)
    await page.screenshot({ path: name('main', 900, 640) })
    // The workspace conversation's empty state and composer.
    await sizeWindow(app, page, 1440, 900)
    await page.getByRole('radiogroup', { name: 'Assistant conversation scope' }).getByRole('radio', { name: 'Workspace' }).click()
    await settle(page)
    await page.screenshot({ path: name('workspace', 1440, 900) })
    const { writeFileSync } = await import('node:fs')
    writeFileSync(`${DIR}/${TAG}-${theme}-grid.json`, JSON.stringify(grid, null, 2))
  })
}
