/**
 * Second-pass review captures (docs/DESIGN_NOTES.md, "Second pass"): the main flows at 1440×900 and
 * 1100×700, each frame in dark and light, plus frame sequences of the moments that move.
 *   cd apps/desktop && NETAIRA_PASS2_OUT=/tmp/pass2 npx playwright test -c e2e/capture/playwright.capture.config.ts pass2
 * Writes <out>/<width>/<nn>-<name>-<theme>.png and, with NETAIRA_PASS2_FRAMES=<dir>, the hero
 * recording's frames (1440 only). Never part of the e2e suite (the capture config only).
 * NETAIRA_PASS2_FINAL=1 also writes the committed finals (docs/ui-polish/after/final-*.png).
 */
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, launchNetaira, MOD, sizeWindow, test, type Netaira } from '../fixtures'
import { setTheme } from './narrow'

const OUT = process.env['NETAIRA_PASS2_OUT'] ?? join(tmpdir(), 'netaira-pass2')
const FRAMES = process.env['NETAIRA_PASS2_FRAMES']
const FINAL = process.env['NETAIRA_PASS2_FINAL'] === '1'
const AFTER = join(__dirname, '../../../../docs/ui-polish/after')
const THEMES = (process.env['NETAIRA_PASS2_THEMES'] ?? 'dark,light').split(',') as ('dark' | 'light')[]
const SIZES = (process.env['NETAIRA_PASS2_SIZES'] ?? '1440x900,1100x700').split(',').map((s) => s.split('x').map(Number) as [number, number])

let seq = 0
async function snap(page: Page, w: number, name: string, opts: { clip?: { x: number; y: number; width: number; height: number }; final?: string; finalTheme?: 'dark' | 'light' } = {}): Promise<void> {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(350)
  const dir = join(OUT, String(w))
  mkdirSync(dir, { recursive: true })
  const n = String(seq++).padStart(2, '0')
  for (const t of THEMES) {
    await setTheme(page, t)
    await page.waitForTimeout(220)
    await page.screenshot({ path: join(dir, `${n}-${name}-${t}.png`), ...(opts.clip ? { clip: opts.clip } : {}) })
    if (FINAL && opts.final && w === 1440 && t === (opts.finalTheme ?? 'dark')) await page.screenshot({ path: join(AFTER, `final-${opts.final}.png`), ...(opts.clip ? { clip: opts.clip } : {}) })
  }
  await setTheme(page, 'dark')
}

/** Frames of the whole window every ~90 ms while `until` is false: motion review and the hero recording. */
function recorder(page: Page, dir: string | undefined) {
  let on = false
  let n = 0
  let loop: Promise<void> = Promise.resolve()
  return {
    start() {
      if (!dir || on) return
      mkdirSync(dir, { recursive: true })
      on = true
      loop = (async () => {
        while (on) {
          await page.screenshot({ path: join(dir, `f${String(n++).padStart(4, '0')}.png`) }).catch(() => {})
          await page.waitForTimeout(90)
        }
      })()
    },
    async stop() {
      on = false
      await loop
    },
    async hold(ms: number) {
      // Keep recording through a still moment so it reads.
      await page.waitForTimeout(ms)
    }
  }
}

/** Park the pointer where it hovers nothing (the title bar's empty middle), so no hover state leaks into a shot. */
const rest = async (page: Page) => {
  const w = await page.evaluate(() => innerWidth)
  await page.mouse.move(Math.round(w * 0.55), 12)
}

const bottom = async (page: Page, h = 40) => {
  const { w, H } = await page.evaluate(() => ({ w: innerWidth, H: innerHeight }))
  return { x: 0, y: H - h, width: w, height: h }
}

async function closeAll(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
}

async function connectModel(hop: Netaira): Promise<ReturnType<Page['getByPlaceholder']>> {
  const { page } = hop
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await expect(setup).toBeVisible()
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  await expect(composer).toBeVisible()
  return composer
}

for (const [W, H] of SIZES) {
  test(`pass 2: main flows at ${W}×${H}`, async ({ hop }) => {
    test.setTimeout(600_000)
    seq = 0
    const { app, page } = hop
    const hero = W === 1440 ? recorder(page, FRAMES) : recorder(page, undefined)
    if (FRAMES && W === 1440) rmSync(FRAMES, { recursive: true, force: true })
    await page.evaluate(() => window.netaira.settings.update({ aiReadOnly: false, aiIntroDismissed: true }))
    await page.reload()
    await sizeWindow(app, page, W, H)
    await rest(page)

    // The empty window: no connection yet.
    await snap(page, W, 'empty', { final: 'empty' })

    // Connect, run a few commands.
    await hop.connect('core-sw1')
    for (const c of ['show clock', 'show ip interface brief']) {
      await page.keyboard.type(c + '\r', { delay: 10 })
      await page.waitForTimeout(400)
    }
    await expect.poll(hop.termText).toMatch(/core-sw1#\s*$/)
    await rest(page)
    await snap(page, W, 'connected')
    await snap(page, W, 'statusbar', { clip: await bottom(page) })
    await page.getByTestId('session-item').click()
    await snap(page, W, 'session-popover')
    await closeAll(page)

    // Split: the launcher in the new pane, then a second device.
    await page.locator('.xterm:visible').first().click()
    await page.keyboard.press(`${MOD}+D`)
    const launcher = page.locator('[data-launcher] input').last()
    await expect(launcher).toBeVisible()
    await snap(page, W, 'split-launcher')
    await launcher.fill('dist-eos1')
    await page.keyboard.press('Enter')
    const pw = page.locator('[role=dialog] input[type=password]')
    await expect.poll(async () => (await pw.isVisible()) || /dist-eos1[#>]\s*$/.test(await hop.termText()), { timeout: 20_000 }).toBe(true)
    if (await pw.isVisible()) {
      await pw.fill('admin')
      await pw.press('Enter')
    }
    await page.waitForTimeout(1500)
    await rest(page)
    await snap(page, W, 'split')
    // Back to core-sw1's pane: Aira works there.
    await page.locator('[data-pane-id]').first().click()

    // Aira: the empty state, then a run (fake model): thinking, reading on the device, the answer.
    const composer = await connectModel(hop)
    await rest(page)
    hero.start()
    await hero.hold(1200)
    await snap(page, W, 'aira-empty')
    hop.llm.ollama.script.push(
      { tools: [{ name: 'run_show_command', arguments: { command: 'ping 192.0.2.1 repeat 6', reason: 'check the uplink peer' } }], thinking: 'Check reachability first.', delayMs: 2200 },
      { tools: [{ name: 'run_show_command', arguments: { command: 'show ip interface brief', reason: 'check the uplinks' } }], delayMs: 900 },
      {
        tools: [
          {
            name: 'propose_config_change',
            arguments: {
              commands: ['interface Gi1/0/2', 'description UPLINK-DIST1', 'no shutdown'],
              rationale: 'Gi1/0/2, the uplink to dist1, is administratively down. Label it and bring it up.',
              rollback: ['interface Gi1/0/2', 'no description', 'shutdown'],
              verify: [{ command: 'show running-config interface Gi1/0/2', expect: 'description UPLINK-DIST1' }]
            }
          }
        ],
        delayMs: 1200
      },
      { tools: [{ name: 'report_verification', arguments: { verified: true, summary: 'Gi1/0/2 is labelled and up.' } }], delayMs: 600 },
      { text: 'Done: **Gi1/0/2** is up and labelled `UPLINK-DIST1`. BGP to dist1 should come back within a minute.', delayMs: 900 }
    )
    await composer.click()
    await composer.fill('Why is the uplink to dist1 down?')
    await page.waitForTimeout(400)
    await composer.press('Enter')
    const rail = page.locator('[data-agent-rail]')
    await expect(rail).toHaveAttribute('data-aira-on', 'thinking')
    await snap(page, W, 'aira-thinking', { final: 'aira-thinking' })
    await expect(rail).toHaveAttribute('data-aira-on', 'working', { timeout: 15_000 })
    await snap(page, W, 'aira-reading', { final: 'aira-mid-run' })

    // The proposal: before and after against the running config.
    const card = page.locator('[data-proposal="config"]')
    await expect(card.getByTestId('backup-diff')).toContainText('UPLINK-DIST1', { timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await hero.hold(1200)
    await snap(page, W, 'proposal-diff', { final: 'proposal-diff' })
    // Read-only on with the card pending, then back off through the confirm.
    await page.getByTestId('read-only-status').click()
    await expect(card.getByTestId('proposal-read-only')).toBeVisible()
    await rest(page)
    await snap(page, W, 'readonly-on', { final: 'read-only' })
    await page.getByTestId('read-only-status').click()
    await expect(page.getByTestId('read-only-confirm')).toBeVisible()
    await snap(page, W, 'readonly-confirm')
    await page.getByTestId('read-only-confirm').getByRole('button', { name: 'Allow changes' }).click()
    const approve = card.getByRole('button', { name: /^Approve/ })
    await expect(approve).toBeEnabled({ timeout: 5000 })
    await approve.hover()
    await hero.hold(600)
    await approve.click()
    const panel = card.getByTestId('change-panel')
    await expect(panel).toHaveAttribute('data-phase', 'awaiting', { timeout: 30_000 })
    await snap(page, W, 'proposal-verified', { final: 'approved' })
    await panel.getByRole('button', { name: 'Confirm' }).click()
    await expect(page.getByText('BGP to dist1 should come back')).toBeVisible({ timeout: 20_000 })
    await hero.hold(2600)
    await hero.stop()
    await rest(page)
    await snap(page, W, 'aira-done')

    // A second proposal, rejected: it folds.
    hop.llm.ollama.script.push(
      { tools: [{ name: 'propose_config_change', arguments: { commands: ['interface Gi1/0/3', 'description SPARE'], rationale: 'Label the unused port.', rollback: ['interface Gi1/0/3', 'no description'], verify: [{ command: 'show running-config interface Gi1/0/3', expect: 'description SPARE' }] } }], delayMs: 400 },
      { text: 'Not applied.' }
    )
    await composer.fill('label Gi1/0/3 as spare')
    await composer.press('Enter')
    const second = page.locator('[data-proposal="config"]').last()
    await expect(second.getByRole('button', { name: 'Reject' })).toBeVisible({ timeout: 20_000 })
    await second.getByRole('button', { name: 'Reject' }).click()
    await expect(second.getByTestId('proposal-folded')).toBeVisible({ timeout: 10_000 })
    await snap(page, W, 'proposal-rejected')

    // A reconnect: the device drops and comes back.
    await page.locator('[data-pane-id]').first().click()
    hop.sims.ios.faults.refuse(5_000)
    hop.sims.ios.faults.drop('close')
    const strip = page.locator('[data-connection-strip]').first()
    await expect(strip).toContainText(/Reconnecting/, { timeout: 10_000 })
    await snap(page, W, 'reconnecting', { final: 'reconnecting' })
    await expect.poll(hop.termText, { timeout: 40_000 }).toMatch(/Reconnected after \d+s/)
    await snap(page, W, 'reconnected')

    // The palette: empty, a device, a question.
    await page.keyboard.press(`${MOD}+K`)
    const input = page.getByRole('combobox', { name: 'Command palette' })
    await expect(input).toBeFocused()
    await snap(page, W, 'palette-empty', { final: 'palette' })
    await input.fill('dist')
    await snap(page, W, 'palette-device')
    await input.fill('why is the bgp neighbor flapping')
    await snap(page, W, 'palette-ask')
    await closeAll(page)

    // Mod+P.
    await page.keyboard.press(`${MOD}+P`)
    await page.waitForTimeout(300)
    await snap(page, W, 'mod-p')
    await closeAll(page)

    // The cheat sheet.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('?')
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
    await snap(page, W, 'cheat-sheet', { final: 'cheat-sheet' })
    await closeAll(page)

    // The device panel.
    await page.locator('.xterm:visible').first().click()
    await page.getByRole('button', { name: 'Show the device panel' }).click()
    const device = page.getByRole('region', { name: 'Device' })
    await expect(device).toBeVisible()
    await page.waitForTimeout(2500)
    await snap(page, W, 'device-panel')
    await page.getByRole('button', { name: /Hide the device panel|Show the device panel/ }).first().click().catch(() => {})

    // Settings.
    await page.keyboard.press(`${MOD}+Comma`)
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings).toBeVisible()
    await snap(page, W, 'settings', { final: 'settings' })
    await closeAll(page)

    // Light theme, the whole window with Aira's conversation.
    if (FINAL && W === 1440) {
      await setTheme(page, 'light')
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(AFTER, 'final-light.png') })
      await setTheme(page, 'dark')
    }
  })
}

test('pass 2: first run, three steps', async () => {
  for (const [W, H] of SIZES) {
    seq = 50
    const { app, page, dir } = await launchNetaira({ env: { NETAIRA_E2E_FIRST_RUN: '1' } })
    try {
      await sizeWindow(app, page, W, H)
      const steps = page.locator('[data-first-run]')
      await expect(steps).toContainText('Step 1 of 3')
      await snap(page, W, 'first-run-1', { final: 'onboarding' })
      await steps.getByTestId('privacy-continue').click()
      await expect(steps).toContainText('Step 2 of 3')
      await snap(page, W, 'first-run-2')
      await steps.getByRole('button', { name: 'Skip', exact: true }).click()
      await expect(steps).toContainText('Step 3 of 3')
      await snap(page, W, 'first-run-3', { final: 'onboarding-aira' })
    } finally {
      await app.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
