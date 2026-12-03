import { MOD, expect, test } from './fixtures'

/**
 * Aira's animated poses (features/ai/aira-clips.ts): off in e2e runs, so other specs see a still
 * page; `data-mascot-motion` turns them on here. The clip follows her state, and Reduce motion
 * takes it out of the page at once.
 */
test('Aira plays the clip for her state; reduced motion stops it', async ({ hop }) => {
  const { page } = hop
  await hop.connect('core-sw1')
  await page.keyboard.press(`${MOD}+I`)
  const setup = page.getByRole('form', { name: 'Connect a model' })
  await setup.getByRole('radio', { name: 'Ollama' }).click()
  await setup.getByLabel('Ollama server').fill(hop.llm.ollama.url)
  await expect(setup.getByRole('combobox', { name: 'Ollama model' })).toHaveText(/qwen3:8b/)
  await setup.getByRole('button', { name: 'Connect' }).click()
  const hero = page.getByTestId('aira-greeting').locator('.aira')
  await expect(hero).toBeVisible()
  // A normal e2e run: still.
  await expect(hero.locator('img.aira-clip')).toHaveCount(0)

  await page.evaluate(() => document.documentElement.setAttribute('data-mascot-motion', ''))
  const state = await hero.getAttribute('data-aira-state')
  await expect(hero).toHaveAttribute('data-aira-clip', state!)
  const clip = hero.locator('img.aira-clip')
  await expect(clip).toHaveAttribute('src', new RegExp(`${state}[^/]*\\.webp$`))
  await expect.poll(() => clip.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(256)

  await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', ''))
  await expect(hero.locator('img.aira-clip')).toHaveCount(0)
  await expect(hero).not.toHaveAttribute('data-aira-clip')
})
