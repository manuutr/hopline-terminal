import { MOD, expect, test } from './fixtures'

/**
 * Citations: inline code in an answer that is a line of this session's output links back to the
 * terminal; Show in terminal scrolls there and selects the line. Other code stays plain.
 */
test('a quoted output line in an answer jumps to the terminal line', async ({ hop }) => {
  const { page } = hop
  await hop.connect('core-sw1')
  await page.keyboard.type('show ip interface brief\r')
  await expect.poll(hop.termText).toMatch(/GigabitEthernet1\/0\/2\s+10\.0\.0\.1/)
  // Push the line out of view, so the jump has to scroll.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.type('show running-config\r')
    await expect.poll(async () => ((await hop.termText()).match(/core-sw1#\s*show running-config/g) ?? []).length).toBe(i + 1)
    await expect.poll(hop.termText).toMatch(/--More--\s*$/)
    await page.keyboard.press('q')
    await expect.poll(hop.termText).toMatch(/core-sw1#\s*$/)
  }

  hop.llm.ollama.script.push({ text: 'Gi1/0/2 is up: `GigabitEthernet1/0/2   10.0.0.1` in the table. Try `show interfaces counters errors` next.' })
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  await composer.fill('is Gi1/0/2 up?')
  await composer.press('Enter')

  const cite = page.locator('[data-cite]')
  await expect(cite).toHaveCount(1)
  await expect(cite).toHaveText('GigabitEthernet1/0/2   10.0.0.1')
  // A command that never ran here stays plain code.
  await expect(page.locator('[data-entry="assistant"] code', { hasText: 'show interfaces counters errors' })).toBeVisible()

  await cite.click()
  // The terminal selects the cited line and scrolls it into view.
  const term = () => page.evaluate(() => {
    const t = (window as unknown as { __netairaTest: { raw(): { getSelection(): string; buffer: { active: { viewportY: number } }; rows: number; getSelectionPosition(): { start: { y: number } } | undefined } | null } }).__netairaTest.raw()
    if (!t) return null
    const pos = t.getSelectionPosition()
    return { text: t.getSelection(), row: pos?.start.y ?? -1, top: t.buffer.active.viewportY, rows: t.rows }
  })
  await expect.poll(async () => (await term())?.text ?? '').toMatch(/GigabitEthernet1\/0\/2\s+10\.0\.0\.1/)
  await expect.poll(async () => { const t = (await term())!; return t.row >= t.top && t.row < t.top + t.rows }).toBe(true)
})
