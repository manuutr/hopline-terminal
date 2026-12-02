import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { MOD, expect, test } from './fixtures'

/**
 * Model and effort for a subscription client, its reasoning streamed while it works, and the model
 * named in the footer (docs/guide/ai-assistant.md › Model and effort, While it works). A stand-in
 * for Codex CLI lists its catalog, writes a reasoning item, waits, then answers.
 */
test('ChatGPT: pick the model and effort, watch the thinking stream, see the model in the footer', async ({ hop }) => {
  const dir = mkdtempSync(join(tmpdir(), 'netaira-e2e-model-'))
  const client = join(dir, 'codex' + (process.platform === 'win32' ? '.exe' : ''))
  const shim = join(dir, 'provider.cjs')
  const argsFile = join(dir, 'args.json')
  const consent = join(dir, 'approved')
  writeFileSync(client, '', { mode: 0o700 })
  writeFileSync(shim, `
    const fs = require('node:fs'), path = require('node:path')
    const args = process.argv.slice(2)
    if (args[0] === 'debug' && args[1] === 'models') {
      const level = e => ({ effort: e, description: e })
      console.log(JSON.stringify({ models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: ['low', 'medium', 'high', 'max'].map(level) },
        { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_reasoning_levels: ['medium', 'high'].map(level) },
        { slug: 'internal', display_name: 'Internal', visibility: 'hide', supported_reasoning_levels: [] }
      ] }))
      return
    }
    const auth = path.join(process.env.CODEX_HOME, 'auth.json')
    if (args.includes('login')) {
      console.log('https://auth.openai.com/codex/device ABCD-1234')
      const poll = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(consent)})) return
        clearInterval(poll)
        fs.writeFileSync(auth, '{"account":"synthetic"}')
      }, 40)
      return
    }
    // Codex app-server: the reasoning summary streams in deltas, slowly enough to watch, then the answer.
    require(${JSON.stringify(join(__dirname, 'codex-app-server.cjs'))})(async ({ params, args, emit, done }) => {
      fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify({ args, turn: params }))
      const wait = ms => new Promise(r => setTimeout(r, ms))
      emit('item/started', { item: { id: 'r1', type: 'reasoning', summary: [], content: [] } })
      for (const d of ['**Reading the interface table**', '\\n\\nGi1/0/1 shows ', 'err-disabled.']) { emit('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: d, summaryIndex: 0 }); await wait(500) }
      emit('item/completed', { item: { id: 'r1', type: 'reasoning', summary: [], content: [] } })
      await wait(800)
      for (const d of ['Gi1/0/1 is err-disabled ', 'by port security.']) { emit('item/agentMessage/delta', { itemId: 'm', delta: d }); await wait(300) }
      emit('item/completed', { item: { id: 'm', type: 'agentMessage', text: 'Gi1/0/1 is err-disabled by port security.' } })
      emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 70, outputTokens: 12 } } })
      done()
    })
  `)
  try {
    await hop.app.evaluate((_electron, { dir, delimiter, client, shim, node }) => {
      process.env.PATH = dir + delimiter + process.env.PATH
      const cp = process.getBuiltinModule('node:child_process') as typeof import('node:child_process')
      const original = cp.spawn
      cp.spawn = ((command: string, args: string[], opts: object) => command === client
        ? original(node, [shim, ...args], opts)
        : original(command, args, opts)) as typeof original
      const mod = process.getBuiltinModule('node:module') as typeof import('node:module')
      mod.syncBuiltinESMExports()
    }, { dir, delimiter, client, shim, node: process.execPath })
    await hop.connect('core-sw1')
    const { page } = hop
    await page.keyboard.press(`${MOD}+I`)
    const setup = page.getByRole('form', { name: 'Connect a model' })
    await setup.getByRole('radio', { name: 'ChatGPT', exact: true }).click()
    await setup.getByRole('button', { name: 'Sign in with ChatGPT' }).click()
    // The verification page is shown as text with Copy, for when no browser opens (WSL).
    await expect(setup.getByTestId('verification-url')).toHaveText('https://auth.openai.com/codex/device')
    await setup.getByRole('button', { name: 'Copy verification link' }).click()
    await expect(setup.getByRole('button', { name: 'Copy verification link' })).toHaveText('Copied')
    expect(await page.evaluate(() => (window as unknown as { __netairaTest: { clipboard: { get: () => string } } }).__netairaTest.clipboard.get())).toBe('https://auth.openai.com/codex/device')
    writeFileSync(consent, 'approved in fixture')
    await setup.getByRole('button', { name: 'Use ChatGPT' }).click()

    // The chip and the composer pill name the model, never just the provider; one click opens the menu.
    const chip = page.getByTestId('ai-provider')
    const pill = page.getByTestId('model-pill')
    await expect(chip).toHaveText('Default model')
    await expect(pill).toHaveText('Default model')
    await pill.click()
    const menu = page.getByRole('dialog', { name: 'Switch model' })
    const find = menu.getByRole('combobox', { name: 'Find a model' })
    await expect(find).toBeFocused()
    await expect(menu.getByRole('group', { name: 'ChatGPT' })).toBeVisible()
    await expect(menu.getByRole('option', { name: /GPT-6\.2-Sol/ })).toBeVisible()
    await expect(menu.getByRole('option', { name: /Internal/ })).toHaveCount(0)
    // A typed id that would be read as a flag is never offered.
    await find.fill('--oss')
    await expect(menu.getByRole('option')).toHaveCount(0)
    // Typing filters; Enter picks the highlighted model.
    await find.fill('6.2')
    await find.press('Enter')
    await expect(menu).toHaveCount(0)
    await expect(pill).toHaveText('gpt-6.2-sol')
    await expect(chip).toHaveText('gpt-6.2-sol')
    // Effort sits at the bottom of the same menu; the header chip opens it too.
    await chip.click()
    await menu.getByRole('radio', { name: 'Low' }).click()
    await expect(pill).toHaveText('gpt-6.2-sol · Low')
    expect((await page.evaluate(() => window.netaira.settings.get())).aiEffort?.chatgpt).toBe('low')
    expect((await page.evaluate(() => window.netaira.settings.get())).accountModels?.chatgpt).toBe('gpt-6.2-sol')
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    // The palette's "Switch model…" opens the same menu.
    await page.keyboard.press(`${MOD}+K`)
    await page.getByRole('combobox', { name: 'Command palette' }).fill('>Switch model')
    await page.getByRole('combobox', { name: 'Command palette' }).press('Enter')
    await expect(menu.getByRole('combobox', { name: 'Find a model' })).toBeFocused()
    await page.keyboard.press('Escape')

    const composer = page.getByPlaceholder(/Ask about core-sw1/)
    await composer.fill('Why is Gi1/0/1 down?')
    await composer.press('Enter')
    // Live: the status line ticks, and the reasoning streams open before the answer.
    await expect(page.getByTestId('ai-status')).toBeVisible()
    const thinking = page.getByTestId('ai-thinking')
    await expect(thinking.getByRole('button', { name: 'Thinking…' })).toHaveAttribute('aria-expanded', 'true')
    await expect(thinking).toContainText('Gi1/0/1 shows err-disabled.')
    // Answered: the block folds, the footer names the model and effort.
    await expect(page.getByText('Gi1/0/1 is err-disabled by port security.', { exact: true })).toBeVisible()
    await expect(thinking.getByRole('button', { name: 'Thinking' })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('ai-run-summary')).toHaveText(/^Answered in \d+(\.\d)?s · gpt-6\.2-sol · low$/)
    // The app-server with the lockdown; the model is data in thread/start, the effort and a detailed summary in turn/start.
    const { args, turn } = JSON.parse(readFileSync(argsFile, 'utf8')) as { args: string[]; turn: Record<string, unknown> }
    expect(args[0]).toBe('app-server')
    expect(args).toContain('approval_policy="never"')
    expect(args.join(' ')).not.toContain('gpt-6.2-sol')
    expect(turn).toMatchObject({ effort: 'low', summary: 'detailed' })
    // Folded reasoning opens again on a click.
    await thinking.getByRole('button', { name: 'Thinking' }).click()
    await expect(thinking).toContainText('Reading the interface table')

    // Local only: the picker offers nothing for a refused provider and says why.
    await chip.click()
    await menu.getByRole('button', { name: 'Assistant settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByTestId('settings-search').fill('keep the assistant')
    await settings.getByTestId('settings-search').press('Enter')
    await settings.getByRole('switch', { name: 'Keep the assistant on this machine' }).click()
    // The saved ChatGPT model and effort stay visible but cannot change while ChatGPT is refused.
    await expect(settings.getByRole('combobox', { name: 'ChatGPT model' })).toBeDisabled()
    await expect(settings.getByRole('radio', { name: 'Low' })).toBeDisabled()
    await settings.getByRole('button', { name: 'Save' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('local-only-status')).toHaveText('Local only')
    // The panel falls back to Connect a model (ChatGPT off), so the picker is gone, and main lists nothing.
    await expect(chip).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'ChatGPT' })).toBeDisabled()
    await expect(page.evaluate(() => window.netaira.ai.models('chatgpt'))).resolves.toMatchObject({ source: 'curated', note: expect.stringMatching(/^Local only/) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
