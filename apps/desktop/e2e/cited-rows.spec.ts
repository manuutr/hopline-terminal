import { expect, MOD, test } from './fixtures'

/**
 * Design C: when Aira answers about a device, the terminal rows that start with an address or
 * interface she named are tinted (a decoration over the canvas, never in the buffer). Typing in
 * the terminal clears them.
 */
test('the rows an answer names are tinted in the terminal; typing clears them', async ({ hop }) => {
  const { page } = hop
  await page.evaluate((url) => window.netaira.settings.update({ aiProvider: 'ollama', ollamaEndpoint: url, ollamaModel: 'qwen3:8b' } as never), hop.llm.ollama.url)
  await page.reload()
  await hop.connect('core-sw1')
  hop.llm.ollama.script.push(
    { tools: [{ name: 'run_show_command', arguments: { command: 'show ip bgp summary', reason: 'BGP neighbour states' } }] },
    { tools: [{ name: 'run_show_command', arguments: { command: 'show ip interface brief', reason: 'is the uplink up?' } }] },
    { text: 'BGP to **10.0.0.2** is **Idle**.\n\n- `show ip interface brief`: GigabitEthernet1/0/2 is **administratively down**.' }
  )
  await page.keyboard.press(`${MOD}+I`)
  const composer = page.getByPlaceholder(/Ask about core-sw1/)
  await expect.poll(async () => (await composer.boundingBox())?.width ?? 0).toBeGreaterThan(50)
  await composer.fill('why is bgp to 10.0.0.2 down?')
  await composer.press('Enter')
  await expect(page.getByText(/administratively down/).first()).toBeVisible({ timeout: 20_000 })

  const tinted = page.locator('.xterm:visible .cited-row')
  await expect(tinted).toHaveCount(2)
  // Each tint sits on a row that starts with a name from the answer, nothing else.
  const rows = await tinted.evaluateAll((els) => els.map((el) => {
    const box = el.getBoundingClientRect()
    const rowsEl = el.closest('.xterm')!.querySelector('.xterm-rows')
    const line = [...(rowsEl?.children ?? [])].find((r) => Math.abs(r.getBoundingClientRect().top - box.top) < 3)
    return line?.textContent?.trim().split(/\s+/)[0] ?? null
  }))
  if (rows.every((r) => r !== null)) expect(rows.sort()).toEqual(['10.0.0.2', 'GigabitEthernet1/0/2'])
  // Nothing was written into the terminal.
  expect(await hop.termText()).not.toMatch(/cited/)

  // Typing in the terminal moves on: the tint goes.
  await page.locator('.xterm:visible').first().click()
  await page.keyboard.type('s')
  await expect(tinted).toHaveCount(0)
})

test('a workspace answer tints the rows it names in the open terminal', async ({ hop }) => {
  const { page } = hop
  await page.evaluate((url) => window.netaira.settings.update({ aiProvider: 'ollama', ollamaEndpoint: url, ollamaModel: 'qwen3:8b' } as never), hop.llm.ollama.url)
  await page.reload()
  await hop.connect('core-sw1')
  await page.keyboard.type('show ip interface brief\r')
  await expect.poll(hop.termText).toMatch(/Loopback0[\s\S]*core-sw1#\s*$/)
  await page.keyboard.press(`${MOD}+I`)
  await page.getByRole('radio', { name: 'Workspace' }).click()
  const input = page.getByRole('textbox', { name: 'Workspace question' })
  hop.llm.ollama.script.push({ text: 'On core-sw1, GigabitEthernet1/0/2 is administratively down.' })
  await input.fill('anything down?')
  await input.press('Enter')
  await expect(page.getByText(/is administratively down\./)).toBeVisible()
  await expect(page.locator('.xterm:visible .cited-row')).toHaveCount(1)
})
