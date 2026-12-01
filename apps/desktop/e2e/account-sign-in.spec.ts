import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { MOD, expect, test } from './fixtures'

for (const [id, label, bin] of [['chatgpt','ChatGPT','codex'], ['copilot','GitHub Copilot','copilot']] as const) {
  test(`${label} supports device authorization, a masked question and disconnect`, async ({ hop }) => {
    const dir = mkdtempSync(join(tmpdir(), 'hopline-e2e-login-'))
    const client = join(dir, bin + (process.platform === 'win32' ? '.exe' : ''))
    const shim = join(dir, 'provider.cjs')
    const consent = join(dir, 'approved')
    const url = id === 'chatgpt' ? 'https://auth.openai.com/codex/device' : 'https://github.com/login/device'
    writeFileSync(client, '', { mode: 0o700 })
    writeFileSync(shim, `
      const fs = require('node:fs'), path = require('node:path')
      const dir = process.env.CODEX_HOME || process.env.COPILOT_HOME
      const auth = path.join(dir, process.env.CODEX_HOME ? 'auth.json' : 'config.json')
      if (process.argv.includes('login')) {
        console.log(${JSON.stringify(url)} + ' ABCD-1234')
        const poll = setInterval(() => {
          if (!fs.existsSync(${JSON.stringify(consent)})) return
          clearInterval(poll)
          fs.writeFileSync(auth, '{"account":"synthetic-secret-credential"}')
        }, 40)
      } else if (process.argv.includes('app-server')) {
        if (!fs.existsSync(auth)) process.exit(1)
        // Codex turns: the app-server (JSON-RPC), answering in deltas.
        require(${JSON.stringify(join(__dirname, 'codex-app-server.cjs'))})(({ prompt, emit, done }) => {
          if (prompt.includes('core-sw1') || !prompt.includes('interface status')) return done('failed', 'unmasked prompt')
          for (const d of ['The fixture ', 'link is up.']) emit('item/agentMessage/delta', { itemId: 'm', delta: d })
          emit('item/completed', { item: { id: 'm', type: 'agentMessage', text: 'The fixture link is up.' } })
          emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 71, outputTokens: 6 } } })
          done()
        })
      } else {
        if (!fs.existsSync(auth)) process.exit(1)
        let input = ''
        process.stdin.on('data', chunk => { input += chunk })
        process.stdin.on('end', () => {
          if (input.includes('core-sw1') || !input.includes('interface status')) process.exit(2)
          const text = 'The fixture link is up.'
          if (process.env.CODEX_HOME) {
            console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }))
            console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 71, output_tokens: 6 } }))
          } else {
            // Copilot CLI runs with --output-format json (JSONL events); the answer is the assistant.message.
            if (!process.argv.includes('--output-format')) process.exit(3)
            console.log(JSON.stringify({ type: 'session.start', data: {} }))
            console.log(JSON.stringify({ type: 'assistant.message', data: { content: text } }))
          }
        })
      }
    `)
    try {
      // Launch a real child process on every OS. Only this test instance redirects the
      // synthetic executable to Node; shipping builds expose no provider override.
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
      await setup.getByRole('radio', { name: label, exact: true }).click()
      await setup.getByRole('button', { name: 'Sign in with ' + label }).click()
      await expect(setup.getByText('ABCD-1234')).toBeVisible()
      await setup.getByRole('button', { name: 'Cancel sign-in' }).click()
      await expect(setup.getByRole('button', { name: 'Open verification page' })).toHaveCount(0)
      await setup.getByRole('button', { name: 'Sign in with ' + label }).click()
      await expect(setup.getByText('ABCD-1234')).toBeVisible()
      writeFileSync(consent, 'approved in fixture')
      await setup.getByRole('button', { name: 'Use ' + label }).click()
      const composer = page.getByPlaceholder(/Ask about core-sw1/)
      await composer.fill('Explain the interface status of core-sw1')
      await composer.press('Enter')
      await expect(page.getByText('The fixture link is up.', { exact: true })).toBeVisible()
      await page.getByTestId('ai-provider').click()
      await page.getByRole('button', { name: 'Assistant settings' }).click()
      const dialog = page.getByRole('dialog', { name: 'Settings' })
      await dialog.getByRole('button', { name: 'Disconnect account' }).click()
      await expect(dialog.getByRole('button', { name: 'Sign in with ' + label })).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(setup.getByRole('button', { name: 'Sign in with ' + label })).toBeVisible()
      const settings = await page.evaluate(() => window.hopline.settings.get())
      expect(settings.connectedAccounts?.[id]).toBe(false)
      expect(JSON.stringify(settings)).not.toContain('synthetic-secret-credential')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
}

test('ChatGPT investigates with tools: calls go through the guard and the audit log, a refused call stays refused', async ({ hop }) => {
  const dir = mkdtempSync(join(tmpdir(), 'hopline-e2e-codex-tools-'))
  const client = join(dir, 'codex' + (process.platform === 'win32' ? '.exe' : ''))
  const shim = join(dir, 'provider.cjs')
  writeFileSync(client, '', { mode: 0o700 })
  // A stand-in for Codex CLI: the first turn asks for two device tools in the fenced protocol, the
  // second answers once the results are back. It refuses to run unless its own tools are off.
  writeFileSync(shim, `
    const fs = require('node:fs'), path = require('node:path')
    const auth = path.join(process.env.CODEX_HOME, 'auth.json')
    const args = process.argv.slice(2)
    if (args.includes('login')) {
      console.log('https://auth.openai.com/codex/device ABCD-1234')
      fs.writeFileSync(auth, '{"account":"synthetic-secret-credential"}')
      return
    }
    const off = ['shell_tool', 'unified_exec', 'apps', 'computer_use'].every(f => args.some((a, i) => a === f && args[i - 1] === '--disable'))
    if (args[0] !== 'app-server' || !off || !args.includes('permissions.hopline.filesystem={":root"="deny"}') || !args.includes('approval_policy="never"')) process.exit(5)
    require(${JSON.stringify(join(__dirname, 'codex-app-server.cjs'))})(({ prompt: input, params, emit, done }) => {
      if (!input.includes('hopline-tool-calls')) return done('failed', 'no tool protocol')
      const fence = '\`\`\`hopline-tool-calls\\n'
      const conversation = input.split('\\nCONVERSATION ')[1] || ''
      const text = conversation.includes('"result_of"')
        ? (/"result_of"[^}]*Cisco IOS/.test(conversation) ?'The switch answered show version through Hopline Terminal.' : 'No result came back.')
        : 'Reading the version.\\n' + fence + JSON.stringify([
            { name: 'run_show_command', input: { command: 'show version', reason: 'Identify the release' } },
            { name: 'run_show_command', input: { command: 'configure terminal', reason: 'Not a read' } }
          ]) + '\\n\`\`\`'
      emit('item/completed', { item: { id: 'm', type: 'agentMessage', text } })
      emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 80, outputTokens: 20 } } })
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
    await expect(setup.getByText(/runs read-only commands itself/)).toBeVisible()
    await setup.getByRole('button', { name: 'Sign in with ChatGPT' }).click()
    await setup.getByRole('button', { name: 'Use ChatGPT' }).click()
    const composer = page.getByPlaceholder(/Ask about core-sw1/)
    await composer.fill('Which software release does this switch run?')
    await composer.press('Enter')
    await expect(page.getByText('The switch answered show version through Hopline Terminal.', { exact: true })).toBeVisible({ timeout: 20_000 })
    const audit = await page.evaluate(() => (window as unknown as { hopline: { audit: { list: (n: number) => Promise<{ source: string; command: string; kind: string; decision: string }[]> } } }).hopline.audit.list(50))
    const agent = audit.filter((a) => a.source === 'agent')
    expect(agent.find((a) => a.command === 'show version')).toMatchObject({ kind: 'read' })
    expect(agent.find((a) => a.command === 'show version')?.decision).not.toBe('refused')
    expect(agent.find((a) => a.command === 'configure terminal')).toMatchObject({ kind: 'config', decision: 'refused' })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
