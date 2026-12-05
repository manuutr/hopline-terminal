import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { makeDevice, startSim } from '../../../packages/simulator/src/index.ts'
import { expect, MOD, showSessions, sizeWindow, test } from './fixtures'

/**
 * Track A after-shots (docs/ui-polish/after/trackA-*.png) and the reconnect recording. Manual only:
 * NETAIRA_TRACKA_CAPTURE=1. Runs in the fixture's throwaway profile against the simulators.
 */
const OUT = join(__dirname, '../../../docs/ui-polish/after')
const shot = async (page: Page, name: string) => {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, `trackA-${name}.png`) })
}

test.describe.configure({ timeout: 600_000 })

test('track A capture: open connections, Mod+P, quick connect, neighbors, tree', async ({ hop }) => {
  test.skip(!process.env['NETAIRA_TRACKA_CAPTURE'])
  mkdirSync(OUT, { recursive: true })
  const { page, app } = hop
  await sizeWindow(app, page, 1440, 900)
  await hop.connect('core-sw1')
  // A split: core-sw1 beside dist-eos1.
  await page.keyboard.press(`${MOD}+D`)
  const launcher = page.locator('[data-launcher] input')
  await expect(launcher).toBeFocused()
  await launcher.fill('dist-eos1')
  await page.keyboard.press('Enter')
  const pw = page.locator('[role=dialog] input[type=password]')
  await expect.poll(async () => (await pw.isVisible()) || /dist-eos1#\s*$/.test(await hop.termText())).toBe(true)
  if (await pw.isVisible()) {
    await pw.fill('admin')
    await pw.press('Enter')
  }
  await expect.poll(hop.termText).toMatch(/dist-eos1#\s*$/)
  // Opening core-sw1 again from the tree focuses it; a copy on purpose (Shift+Enter) is numbered.
  await showSessions(page)
  const sim = await startSim({ device: makeDevice('junos'), port: 0 })
  try {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press(`${MOD}+O`)
    await page.getByRole('textbox', { name: 'Quick connect' }).fill(`admin@127.0.0.1:${sim.port}`)
    await page.getByRole('textbox', { name: 'Quick connect' }).press('Enter')
    await expect(pw).toBeVisible()
    await pw.fill('admin')
    await pw.press('Enter')
    await expect.poll(hop.termText).toMatch(/>\s*$/)
    await expect(page.getByRole('tab', { selected: true })).not.toHaveAccessibleName(/127\.0\.0\.1/)
    await shot(page, 'quick-connect-renamed')
    await page.getByRole('tab', { selected: true }).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: /^Save as / })).toBeVisible()
    await shot(page, 'quick-connect-save-as')
    await page.keyboard.press('Escape')

    await page.getByRole('tab').first().click()
    await shot(page, 'open-connections-split')

    await page.keyboard.press(`${MOD}+P`)
    await page.keyboard.type('core')
    await shot(page, 'mod-p')
    await page.keyboard.press('Escape')

    // Tree: Recent leaves out what is open or pinned; the context menu offers another connection.
    await page.getByRole('treeitem').filter({ hasText: 'core-sw1' }).first().click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Open another connection' })).toBeVisible()
    await shot(page, 'tree-menu')
    await page.keyboard.press('Escape')
    await shot(page, 'tree')

    // Neighbors diagram.
    await page.getByRole('tab').first().click()
    await page.locator('.xterm:visible').first().click()
    await page.getByRole('button', { name: 'Show the device panel' }).click()
    const panel = page.getByRole('region', { name: 'Device' })
    await expect(panel.getByRole('group', { name: /Diagram of the links of/ })).toBeVisible({ timeout: 30_000 })
    await shot(page, 'neighbors-diagram')
    await sizeWindow(app, page, 1100, 760)
    await shot(page, 'neighbors-diagram-narrow')
    await sizeWindow(app, page, 1440, 900)
  } finally {
    await sim.close()
  }
})

test('track A capture: reconnect strip, recovery, recording, gave up', async ({ hop }) => {
  test.skip(!process.env['NETAIRA_TRACKA_CAPTURE'])
  mkdirSync(OUT, { recursive: true })
  const { page, app } = hop
  await sizeWindow(app, page, 1440, 900)
  await hop.connect('core-sw1')
  await page.keyboard.type('show clock\r')
  await expect.poll(hop.termText).toMatch(/core-sw1#\s*$/)

  // The recording: the pane region, every 200 ms, from the drop to the summary line.
  const frames = mkdtempSync(join(tmpdir(), 'trackA-frames-'))
  const box = (await page.locator('[data-terminal-area]').boundingBox())!
  const clip = { x: box.x, y: box.y, width: Math.min(box.width, 900), height: 300 }
  let n = 0
  let recording = true
  const record = (async () => {
    while (recording) {
      await page.screenshot({ path: join(frames, `f${String(n++).padStart(4, '0')}.png`), clip })
      await page.waitForTimeout(200)
    }
  })()
  await page.waitForTimeout(800)
  hop.sims.ios.faults.refuse(7_000)
  hop.sims.ios.faults.drop('close')
  const strip = page.locator('[data-connection-strip]')
  await expect(strip).toContainText(/Reconnecting in \d+s/)
  await shot(page, 'reconnect-strip')
  await expect(strip).toContainText(/Reconnecting in 4s/, { timeout: 10_000 })
  await shot(page, 'reconnect-strip-second-wait')
  await expect.poll(hop.termText, { timeout: 30_000 }).toMatch(/Reconnected after \d+s/)
  await page.waitForTimeout(1500)
  recording = false
  await record
  await shot(page, 'reconnected')
  const webp = join(OUT, 'trackA-reconnect.webp')
  // Lossy, 200 ms a frame, looping (libwebp's img2webp; the frames are mostly dark terminal, so small).
  const files = Array.from({ length: n }, (_, i) => join(frames, `f${String(i).padStart(4, '0')}.png`))
  execFileSync('img2webp', ['-loop', '0', '-lossy', '-q', '50', '-m', '6', '-d', '200', ...files, '-o', webp])
  rmSync(frames, { recursive: true, force: true })

  // Gave up: the device stays away through every attempt (about five minutes of backoff).
  hop.sims.ios.faults.refuse(600_000)
  hop.sims.ios.faults.drop('close')
  await expect(page.locator('[data-gave-up]')).toBeVisible({ timeout: 360_000 })
  await shot(page, 'gave-up')
})
