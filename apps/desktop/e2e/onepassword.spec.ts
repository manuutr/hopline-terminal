import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { makeIosDevice, startSim, type RunningSim } from '../../../packages/simulator/src/index.ts'
import { MOD, expect, test, waitForWorkspace } from './fixtures'

/**
 * A credential profile that reads its password from 1Password. The `op` here is a fake in a temp
 * folder (HOPLINE_E2E_OP_DIR, honoured only in e2e dev builds): the real 1Password CLI never runs.
 */
const SECRET = 'Op-Sim-Canary-Pw-7731'
const REF = 'op://Lab/Core switch/password'
const opDir = mkdtempSync(join(tmpdir(), 'hopline-fake-op-'))
writeFileSync(
  join(opDir, 'op'),
  [
    '#!/bin/sh',
    `echo "$1 $2" >> "${opDir}/runs"`,
    `if [ "$1" = read ] && [ "$2" = "${REF}" ]; then printf '%s\\n' '${SECRET}'; exit 0; fi`,
    `echo '[ERROR] 2026/12/01 10:00:00 could not read secret: "Nope" isn'"'"'t an item in the "Lab" vault.' >&2`,
    'exit 1'
  ].join('\n') + '\n'
)
chmodSync(join(opDir, 'op'), 0o755)

let sim: RunningSim
test.skip(process.platform === 'win32', 'the fake op is a shell script')
test.use({ hopEnv: { HOPLINE_E2E_OP_DIR: opDir } })
test.beforeAll(async () => {
  sim = await startSim({ device: makeIosDevice(), port: 0, password: SECRET })
})
test.afterAll(async () => {
  await sim.close()
  rmSync(opDir, { recursive: true, force: true })
})

async function openCredentials(page: Page) {
  await waitForWorkspace(page)
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('tab', { name: 'Credentials' }).click()
}

/** Every file under the profile folder that holds the text (database, logs, scrollback). */
function filesContaining(dir: string, text: string): string[] {
  const hits: string[] = []
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      const st = statSync(p)
      if (st.isDirectory()) walk(p)
      else if (st.size < 64 * 1024 * 1024 && readFileSync(p).includes(Buffer.from(text))) hits.push(p)
    }
  }
  walk(dir)
  return hits
}

test('a profile reads its password from 1Password at connect time; the value never reaches the renderer or disk', async ({ hop }) => {
  const { page, dir } = hop
  await openCredentials(page)
  await page.getByRole('button', { name: 'Add profile' }).click()
  const dlg = page.getByRole('dialog', { name: 'New credential profile' })
  await dlg.getByLabel('Profile name').fill('Core from 1Password')
  await dlg.getByLabel('Username').fill('admin')
  await dlg.getByRole('radio', { name: 'From 1Password' }).click()
  const ref = dlg.getByLabel('1Password reference')
  const testBtn = dlg.getByRole('button', { name: 'Test', exact: true })
  const add = dlg.getByRole('button', { name: 'Add profile' })

  // Not a reference: nothing can run, nothing can be saved.
  await ref.fill('--account evil')
  await expect(testBtn).toBeDisabled()
  await expect(add).toBeDisabled()
  // A reference 1Password does not know: a specific message, nothing op printed.
  await ref.fill('op://Lab/Nope/password')
  await testBtn.click()
  await expect(dlg.getByRole('alert')).toContainText('could not find that item or field')
  await expect(dlg.getByRole('alert')).not.toContainText('Nope')
  // The right one: success only, never the value.
  await ref.fill(REF)
  await testBtn.click()
  await expect(dlg.getByRole('status')).toContainText('Read from 1Password')
  await add.click()
  await expect(dlg).toBeHidden()
  await expect(page.locator('[data-credential="Core from 1Password"]')).toContainText('from 1Password')

  // Editing shows the reference (not a secret) back.
  await page.locator('[data-credential="Core from 1Password"]').getByRole('button', { name: /Edit/ }).click()
  const edit = page.getByRole('dialog', { name: 'Edit Core from 1Password' })
  await expect(edit.getByLabel('1Password reference')).toHaveValue(REF)
  await edit.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()

  // A session with the profile: main reads the password when it connects (first binding confirmed by the fixture's dialog stub).
  await page.getByRole('button', { name: 'New session' }).click()
  const s = page.getByRole('dialog', { name: 'New session' })
  await s.getByPlaceholder('core-sw1').fill('op-sw')
  await s.getByPlaceholder('10.0.0.1 or hostname').fill('127.0.0.1')
  await s.locator('input[type=number]').first().fill(String(sim.port))
  await s.locator('select').filter({ hasText: 'Ask for password on connect' }).selectOption({ label: 'Core from 1Password (admin · 1Password)' })
  await s.getByRole('button', { name: 'Add session' }).click()
  await expect(s).toBeHidden()
  await page.getByText('op-sw', { exact: true }).first().dblclick()
  await expect.poll(hop.termText).toMatch(/core-sw1#\s*$/)
  expect(await hop.termText()).toContain('authenticated with password')
  await expect(page.locator('[role=dialog] input[type=password]')).toHaveCount(0)

  // The audit log names the profile and the reference.
  const audit = await page.evaluate(() => (window as unknown as { hopline: { audit: { list(n: number): Promise<{ command: string; reason: string }[]> } } }).hopline.audit.list(50))
  expect(audit.find((r) => r.command === '(credential from 1Password)')?.reason).toContain(`profile "Core from 1Password" from 1Password (${REF})`)

  // The value went to the device and nowhere else this side can see or keep.
  const rendererState = await page.evaluate(async () => {
    const h = (window as unknown as { hopline: { credentials: { list(): Promise<unknown> }; audit: { list(n: number): Promise<unknown> } } }).hopline
    return JSON.stringify([document.body.innerText, [...document.querySelectorAll('input')].map((i) => i.value), { ...localStorage }, await h.credentials.list(), await h.audit.list(200)])
  })
  expect(rendererState).not.toContain(SECRET)
  expect(filesContaining(dir, SECRET)).toEqual([])
  expect(readFileSync(join(opDir, 'runs'), 'utf8')).toContain(`read ${REF}`)
})
