/**
 * Motion (1.4) frame sequences: the assistant dock View Transition, the theme reveal, pane zoom,
 * a new split pane and the open-connections insert/remove, under normal and reduced motion.
 * Every running animation (View Transition pseudo-elements included) is paused and stepped, so the
 * frames are the compositor's real keyframes. Also measures that the terminal refits once per dock
 * toggle and that its canvas matches its box afterwards (no stale or stretched snapshot).
 *   NETAIRA_SHOTS_OUT=/path npx playwright test -c e2e/capture/playwright.capture.config.ts motion.capture
 */
import type { Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, MOD, showSessions, sizeWindow, test } from '../fixtures'

const OUT = join(process.env.NETAIRA_SHOTS_OUT ?? mkdtempSync(join(tmpdir(), 'netaira-motion-')), 'motion')

/** Pause every animation the moment it starts (WAAPI and View Transitions). */
async function freezeMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __freeze: boolean; __vtCount: number }
    w.__freeze = true
    w.__vtCount = 0
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = ((cb: () => void) => {
      const t = start(cb)
      t.ready.then(() => { if (w.__freeze) for (const a of document.getAnimations()) if (Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.pause(); setTimeout(() => w.__vtCount++, 0) }, () => {})
      return t
    }) as typeof document.startViewTransition
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      const a = animate.apply(this, args)
      if (w.__freeze && Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.pause()
      return a
    }
  })
}

/** Step all paused animations through the fractions and screenshot each. */
async function frames(page: Page, dir: string, name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<number> {
  mkdirSync(dir, { recursive: true })
  const longest = await page.evaluate(() => Math.max(0, ...document.getAnimations().map((a) => Number(a.effect?.getComputedTiming().endTime ?? 0)).filter(Number.isFinite)))
  const fractions = longest ? [0, .15, .35, .6, 1] : [1]
  for (const [i, f] of fractions.entries()) {
    await page.evaluate((t) => { for (const a of document.getAnimations()) if (a.playState === 'paused') a.currentTime = Math.min(t, Number(a.effect?.getComputedTiming().endTime ?? t)) }, longest * f)
    await page.screenshot({ path: join(dir, `${name}-${i}.png`), clip })
  }
  await page.evaluate(() => { for (const a of document.getAnimations()) if (a.playState === 'paused') a.finish() })
  await page.waitForTimeout(300)
  // Stepping by hand can leave the pseudo-tree up; the app's own runs end on their own (zoom spike).
  await page.evaluate(() => (document as unknown as { activeViewTransition?: ViewTransition }).activeViewTransition?.skipTransition())
  return longest
}

const waitVt = (page: Page, n: number) => expect.poll(() => page.evaluate(() => (window as unknown as { __vtCount: number }).__vtCount)).toBeGreaterThanOrEqual(n)

for (const reduced of [false, true]) {
  test('motion frames ' + (reduced ? 'reduced' : 'normal'), async ({ hop }) => {
    const { page } = hop
    const dir = join(OUT, reduced ? 'reduced' : 'normal')
    await sizeWindow(hop.app, page, 1280, 760)
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await hop.connect('core-sw1')
    await page.keyboard.type('show interfaces status\r')
    await expect.poll(hop.termText).toContain('Gi1/0/2')
    await showSessions(page)
    await page.waitForTimeout(400)
    await freezeMotion(page)
    const report: Record<string, unknown> = {}

    // 1. Assistant dock: open and close as one View Transition; the terminal refits once each way.
    await page.evaluate(() => {
      const w = window as unknown as { __resizes: number; __netairaTest: { raw(): { onResize(cb: () => void): void } | null } }
      w.__resizes = 0
      w.__netairaTest.raw()?.onResize(() => w.__resizes++)
    })
    for (const step of ['dock-open', 'dock-close']) {
      await page.keyboard.press(`${MOD}+I`)
      if (!reduced) await waitVt(page, step === 'dock-open' ? 1 : 2)
      report[step + '-ms'] = await frames(page, dir, step)
    }
    await page.waitForTimeout(300)
    report.terminalResizes = await page.evaluate(() => (window as unknown as { __resizes: number }).__resizes)
    report.canvasFits = await page.evaluate(() => {
      const screen = document.querySelector<HTMLElement>('[data-pane-id] .xterm-screen')
      const pane = document.querySelector<HTMLElement>('[data-pane-id]')
      if (!screen || !pane) return null
      return { screen: screen.getBoundingClientRect().width, pane: pane.getBoundingClientRect().width }
    })

    // 2. Pane split (new pane wipes in), zoom in and out, close (fade).
    await page.locator('.xterm:visible').first().click()
    await page.keyboard.press(`${MOD}+D`)
    await expect(page.locator('[data-pane-id]')).toHaveCount(2)
    report['split-ms'] = await frames(page, dir, 'split')
    for (const step of ['zoom-in', 'zoom-out']) {
      const n = await page.evaluate(() => (window as unknown as { __vtCount: number }).__vtCount)
      await page.keyboard.press(`${MOD}+Enter`)
      if (!reduced) await waitVt(page, n + 1)
      report[step + '-ms'] = await frames(page, dir, step)
    }
    await expect(page.locator('[data-pane-id]')).toHaveCount(2)

    // 3. Open connections: a row arrives, a row leaves.
    const strip = page.locator('[data-open-connections]')
    await page.evaluate(() => { (window as unknown as { __freeze: boolean }).__freeze = false })
    await hop.connect('dist-eos1')
    await page.waitForTimeout(400)
    const box = (await strip.boundingBox())!
    await page.evaluate(() => { (window as unknown as { __freeze: boolean }).__freeze = true })
    await page.getByRole('tab', { name: 'dist-eos1', exact: true }).focus()
    await page.keyboard.press('Delete')
    const confirm = page.getByRole('dialog').getByRole('button', { name: /^Close/ })
    if (await confirm.isVisible().catch(() => false)) await confirm.click()
    await expect(page.getByRole('tab', { name: 'dist-eos1', exact: true })).toHaveCount(0)
    report['tab-remove-ms'] = await frames(page, dir, 'tab-remove', box)
    await page.evaluate(() => { (window as unknown as { __freeze: boolean }).__freeze = false })
    await page.waitForTimeout(200)

    // 4. Theme reveal from the clicked option (Settings › General › Theme previews live).
    await page.evaluate(() => { (window as unknown as { __freeze: boolean }).__freeze = true })
    await page.keyboard.press(`${MOD}+Comma`)
    const dlg = page.getByRole('dialog', { name: 'Settings' })
    await expect(dlg).toBeVisible()
    await page.evaluate(() => { for (const a of document.getAnimations()) if (Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.finish() })
    const before = await page.evaluate(() => (window as unknown as { __vtCount: number }).__vtCount)
    await dlg.getByRole('radio', { name: 'Light', exact: true }).click()
    if (!reduced) await waitVt(page, before + 1)
    report['theme-ms'] = await frames(page, dir, 'theme')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.keyboard.press('Escape')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    report.vtCount = await page.evaluate(() => (window as unknown as { __vtCount: number }).__vtCount)
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2))
    console.log(reduced ? 'reduced' : 'normal', JSON.stringify(report))
    if (reduced) expect(report.vtCount).toBe(0)
  })
}

test('motion frames handoff', async ({ hop }) => {
  const { page } = hop
  const dir = join(OUT, 'normal')
  await sizeWindow(hop.app, page, 1280, 760)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  hop.llm.ollama.script.push({ text: 'Gi1/0/2 is **administratively down**. Check it with:\n\n```cli\nshow interfaces GigabitEthernet1/0/2\n```' })
  await page.evaluate(() => window.netaira.settings.update({ aiReadOnly: false }))
  await page.reload()
  await hop.connect('core-sw1')
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  await expect(page.getByPlaceholder(/Ask about core-sw1/)).toBeVisible()
  await page.keyboard.press(`${MOD}+I`)
  await expect(page.locator('.assistant-dock')).toHaveAttribute('data-open', 'false')
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.press(`${MOD}+L`)
  const input = page.getByPlaceholder(/Ask about core-sw1/).last()
  await input.fill('why is Gi1/0/2 down?')
  await input.press('Enter')
  const go = page.getByRole('button', { name: 'Continue in panel' })
  await expect(go).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(400)
  await freezeMotion(page)
  await go.click()
  await waitVt(page, 1)
  const ms = await frames(page, dir, 'handoff')
  await expect(page.locator('[data-vt-thread]')).toBeVisible()
  console.log('handoff', ms)
})
