import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, MOD, test } from './fixtures'

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
/** A valid 1×1 PNG: the renderer scales it to 96×96. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

type Persona = { id: string; name: string; avatar: string; about: string }
const settings = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { netaira: { settings: { get: () => Promise<{ assistantPersonas: Persona[]; assistantPersonaId: string }> } } }).netaira.settings.get())

test('persona: Aira by default; create one with an uploaded avatar, switch from the header, edit, reset and delete', async ({ hop }) => {
  const { page, dir } = hop
  if ((await page.getByRole('button', { name: 'Toggle assistant', exact: true }).getAttribute('aria-pressed')) !== 'true') await page.keyboard.press(MOD + '+I')
  const panel = page.locator('aside[aria-label=Assistant]')
  await expect(panel).toBeVisible()
  const header = panel.getByTestId('ai-persona')
  await expect(header).toHaveText('Aira')
  await expect(header.locator('img')).toHaveJSProperty('complete', true)
  expect(await header.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)

  // New persona from the header menu: template, name, uploaded avatar, Ctrl/⌘+Enter creates it.
  await header.click()
  await page.getByRole('menuitem', { name: 'New persona…' }).click()
  const dlg = page.getByRole('dialog', { name: 'New persona' })
  await expect(dlg.getByTestId('persona-name')).toBeFocused()
  await dlg.getByTestId('persona-template').click()
  await page.getByRole('menuitem', { name: 'Change reviewer' }).click()
  await expect(dlg.getByTestId('persona-about')).toHaveValue(/maintenance window/)
  await dlg.getByTestId('persona-name').fill('Nightshift')
  await dlg.getByTestId('persona-avatar').click()
  const file = join(dir, 'avatar.png')
  writeFileSync(file, PNG)
  await page.getByTestId('persona-avatar-file').setInputFiles(file)
  await expect(dlg.getByTestId('persona-avatar').locator('img')).toHaveAttribute('src', /^data:image\/png;base64,/)
  await dlg.getByTestId('persona-about').fill('Calm at 3 am. Short answers.')
  await dlg.getByTestId('persona-about').press(`${mod}+Enter`)
  await expect(dlg).toBeHidden()

  // Created and made active; main stored a 96×96 PNG.
  await expect(header).toHaveText('Nightshift')
  const s = await settings(page)
  const mine = s.assistantPersonas.find((p) => p.name === 'Nightshift')!
  expect(s.assistantPersonaId).toBe(mine.id)
  expect(mine.about).toBe('Calm at 3 am. Short answers.')
  const png = Buffer.from(mine.avatar.split(',')[1]!, 'base64')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([96, 96])

  // Main refuses what the dialog would not send: an oversized avatar, an SVG, a long name.
  const refused = await page.evaluate(async (p) => {
    const api = (window as unknown as { netaira: { settings: { update: (x: unknown) => Promise<unknown> } } }).netaira.settings
    const out: boolean[] = []
    for (const bad of [{ ...p, avatar: 'data:image/png;base64,' + 'A'.repeat(40_000) }, { ...p, avatar: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }, { ...p, name: 'x'.repeat(41) }])
      out.push(await api.update({ assistantPersonas: [bad] }).then(() => false, () => true))
    return out
  }, mine)
  expect(refused).toEqual([true, true, true])

  // Switch back from the header menu.
  await header.click()
  await page.getByRole('menuitemradio', { name: 'Aira' }).click()
  await expect(header).toHaveText('Aira')
  await expect(page.getByRole('menu')).toHaveCount(0)

  // Settings › Assistant › Persona: edit a built-in (shows "edited"), reset it, delete our own.
  await header.click()
  await page.getByRole('menuitem', { name: 'Manage personas…' }).click()
  const settingsDlg = page.getByRole('dialog', { name: 'Settings' })
  const row = settingsDlg.locator('[data-setting-key="assistantPersonas"]')
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Edit Terse' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit persona' })
  await edit.getByTestId('persona-about').fill('One line answers.')
  await edit.getByTestId('persona-save').click()
  await expect(edit).toBeHidden()
  const terse = row.locator('[data-persona="builtin:terse"]')
  await expect(terse).toContainText('edited')
  await terse.getByRole('button', { name: 'Reset Terse' }).click()
  await expect(terse).not.toContainText('edited')
  expect((await settings(page)).assistantPersonas.some((p) => p.id === 'builtin:terse')).toBe(false)
  await row.getByRole('button', { name: 'Delete Nightshift' }).click()
  await page.getByRole('alertdialog', { name: /Delete Nightshift/ }).or(page.getByRole('dialog', { name: /Delete Nightshift/ })).getByRole('button', { name: 'Delete' }).click()
  await expect(row.locator(`[data-persona="${mine.id}"]`)).toHaveCount(0)
  expect((await settings(page)).assistantPersonas).toEqual([])
})
