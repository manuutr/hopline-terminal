import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openDb } from '../src/main/db'
import { Repo } from '../src/main/db/repo'
import { EgressLog } from '../src/main/egress/store'
import { AccountClients, codexAnswer, codexFlags, codexServerFlags, parseToolReply, TOOL_FENCE } from '../src/main/llm/account-clients'
import { fakeCodexServer } from './fake-codex-server'
import { DEVICE_TOOL_SPECS } from '../src/main/agent/device-tools'
import { AgentLoop, type Conversation } from '../src/main/agent/loop'
import { checkImage } from '../src/main/llm/images'
import { safeProvider } from '../src/main/llm/safe'
import { AiService } from '../src/main/llm/service'
import { PolicyService, parsePolicy } from '../src/main/policy/policy'
import { SettingsService } from '../src/main/settings'
import { DataKey } from '../src/main/vault/datakey'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
const secret = 'only-the-vendor-should-see-this-fixture'
const fakeUrls = { chatgpt: 'https://auth.openai.com/codex/device', copilot: 'https://github.com/login/device' }

it.each(['chatgpt','copilot'] as const)('%s authorizes, restores encrypted client state, and passes only masked evidence to the CLI', async id => {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'netaira-account-test-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const repo = new Repo(db)
  const settings = new SettingsService(repo, key)
  const log = new EgressLog(db, key)
  let authorize!: () => void
  const consent = new Promise<void>(resolve => { authorize = resolve })
  let received = '', codexAuth = ''
  // ChatGPT turns go through Codex app-server (JSON-RPC); sign-in still runs `codex login`.
  const codex = fakeCodexServer(async ({ prompt, emit, done }) => {
    received = prompt
    codexAuth = await readFile(join(codex.calls.at(-1)!.env.CODEX_HOME!, 'auth.json'), 'utf8')
    emit('item/completed', { item: { id: 'm', type: 'agentMessage', text: 'The link is down.' } })
    emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 61, outputTokens: 6 } } })
    done()
  })
  vi.stubEnv('OPENAI_API_KEY', 'ambient-key')
  vi.stubEnv('GITHUB_TOKEN', 'ambient-token')
  const accounts = new AccountClients(root, settings, async (_bin, args, opts) => {
    expect(opts.env.OPENAI_API_KEY).toBeUndefined()
    expect(opts.env.GITHUB_TOKEN).toBeUndefined()
    const home = (id === 'chatgpt' ? opts.env.CODEX_HOME : opts.env.COPILOT_HOME)!
    const stateFile = join(home, id === 'chatgpt' ? 'auth.json' : 'config.json')
    if (args[0] === 'login') {
      opts.onOutput?.(secret + ' ' + fakeUrls[id] + '\n')
      opts.onOutput?.('ABCD-1234')
      await consent
      await writeFile(stateFile, secret)
      return ''
    }
    expect(await readFile(stateFile, 'utf8')).toBe(secret)
    received = opts.input!
    expect(args).toContain('--available-tools=')
    await writeFile(args[args.indexOf('--usage-output-file') + 1]!, JSON.stringify({ modelMetrics: { fixture: { usage: { inputTokens: 61, outputTokens: 6 } } } }))
    await writeFile(join(home, 'session-store.db'), received)
    return JSON.stringify({ type: 'session.start', data: {} }) + '\n' + JSON.stringify({ type: 'assistant.message', data: { content: 'The link is down.' } }) + '\n'
  }, async () => 'official-test-client', codex.serve)
  const ai = new AiService(settings, { accounts, egress: log })
  try {
    expect(await ai.account(id, 'start')).toMatchObject({ phase: 'starting' })
    await vi.waitFor(() => expect(accounts.status(id)).toEqual({ phase: 'authorize', code: 'ABCD-1234', verificationUrl: fakeUrls[id] }))
    expect(settings.get().connectedAccounts?.[id]).toBe(false)
    authorize()
    await vi.waitFor(() => expect(accounts.status(id).phase).toBe('connected'))
    expect(JSON.stringify(settings.get())).not.toContain(secret)
    const encrypted = repo.getSetting('account_' + id + '_dek')!
    expect(Buffer.from(encrypted, 'base64').includes(Buffer.from(secret))).toBe(false)
    expect(await readdir(root)).toEqual([])
    await ai.connect({ provider: id, model: 'Account default' })
    const provider = safeProvider(await ai.provider())
    const result = await provider.turn({
      system: 'Inspect dc-west', meta: { sessionName: 'dc-west' }, signal: new AbortController().signal, tools: [],
      messages: [{ role: 'user', parts: [{ type: 'text', text: 'dc-west#show interface\nPort Description: Payroll transit\nGi1/2 down' }] }],
      onText: () => {}, onThinking: () => {}
    })
    expect(provider.capabilities?.tools).toBe(true)
    expect(provider.capabilities?.fleet).toBe(false)
    expect(result).toMatchObject({ stop: 'end', usage: { inputTokens: 61, outputTokens: 6 } })
    if (id === 'chatgpt') {
      const call = codex.calls[0]!
      expect(call.args).toEqual(codexServerFlags)
      expect(call.env.OPENAI_API_KEY).toBeUndefined()
      expect(call.env.GITHUB_TOKEN).toBeUndefined()
      expect(codexAuth).toBe(secret)
      // An ephemeral thread with approval "never", and never a sandbox of its own (the netaira profile stays).
      const start = call.sent.find(m => m['method'] === 'thread/start')!['params'] as Record<string, unknown>
      expect(start).toMatchObject({ ephemeral: true, approvalPolicy: 'never' })
      expect(start).not.toHaveProperty('sandbox')
      expect(start).not.toHaveProperty('model')
    }
    expect(received).not.toMatch(/dc-west|Payroll transit|ambient-|only-the-vendor/)
    expect(received).toContain('Gi1/2 down')
    const entry = await log.get(log.list()[0]!.id)
    expect(JSON.parse(entry!.payload!).prompt).toBe(received)
    expect(await readdir(root)).toEqual([])
    expect(await ai.account(id, 'disconnect')).toEqual({ phase: 'idle' })
    expect(await settings.accountProfile(id)).toBeNull()
    expect(settings.get().aiConfigured).toBe(false)
  } finally { accounts.close(); vi.unstubAllEnvs(); db.close(); await rm(root, { recursive: true, force: true }) }
})

it('blocks sign-in under team policy and cancels pending consent without retaining credentials', async () => {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'netaira-account-cancel-'))
  const settings = new SettingsService(new Repo(db))
  const bin = vi.fn(async () => 'fixture')
  const accounts = new AccountClients(root, settings, async (_, __, { signal, onOutput }) => {
    onOutput?.(fakeUrls.chatgpt + ' AAAA-BBBB')
    await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Cancelled')), { once: true }))
    return ''
  }, bin)
  try {
    for (const p of [{ allowedProviders: ['openai'] }, { requireEgressLog: true }]) {
      const policy = new PolicyService(parsePolicy(JSON.stringify({ version: 1, ...p }), '/policy.json'))
      const ai = new AiService(settings, { accounts, policy })
      expect(await ai.account('chatgpt','start')).toMatchObject({ phase: 'error' })
      expect(await ai.test({ provider: 'chatgpt', model: 'default' })).toMatchObject({ code: 'policy' })
    }
    expect(bin).not.toHaveBeenCalled()
    await mkdir(join(root, 'unrelated'))
    await accounts.action('chatgpt','start')
    await vi.waitFor(() => expect(accounts.status('chatgpt').phase).toBe('authorize'))
    expect(await accounts.action('chatgpt','cancel')).toEqual({ phase: 'idle' })
    expect(settings.get().connectedAccounts?.chatgpt).toBe(false)
    expect(await readdir(root)).toEqual(['unrelated'])
  } finally { accounts.close(); db.close(); await rm(root, { recursive: true, force: true }) }
})

const fence = (body: string) => '```' + TOOL_FENCE + '\n' + body + '\n```'

it('reads tool calls only from a protocol block that ends the reply', () => {
  const tools = DEVICE_TOOL_SPECS
  expect(parseToolReply('The interface is up.', tools)).toBeNull()
  // A block in the middle (say, quoted back) is not a call.
  expect(parseToolReply(fence('[{"name":"run_show_command","input":{"command":"show clock","reason":"x"}}]') + '\nThat was the call.', tools)).toBeNull()
  const ok = parseToolReply('Checking the release.\n' + fence('[{"name":"run_show_command","input":{"command":"get system status","reason":"Release"}}]'), tools)!
  expect(ok.text).toBe('Checking the release.')
  expect(ok.calls).toMatchObject([{ type: 'tool_call', name: 'run_show_command', input: { command: 'get system status', reason: 'Release' } }])
  expect(ok.calls[0]!.invalid).toBeUndefined()
  // A single object is accepted as a list of one.
  expect(parseToolReply(fence('{"name":"run_show_command","input":{"command":"show clock","reason":"x"}}'), tools)!.calls).toHaveLength(1)
  const bad = parseToolReply(fence('[{"name":"shell","input":{"cmd":"rm -rf /"}},{"name":"run_show_command","input":"show clock"}]'), tools)!
  expect(bad.calls.map(c => c.invalid)).toEqual([expect.stringContaining('not one of the tools'), expect.stringContaining('not a JSON object')])
  expect(parseToolReply(fence('not json'), tools)!.calls[0]!.invalid).toContain('JSON array')
  // Calls never get through when no tools were offered.
  expect(parseToolReply(fence('[{"name":"run_show_command","input":{}}]'), [])!.calls[0]!.invalid).toBeDefined()
})

// Security review 1.5 L5: echoed device text must not become a call, and hostile model output must
// not stall main.
it('needs the block at line start, alone, and parses in linear time', () => {
  const tools = DEVICE_TOOL_SPECS
  const call = '[{"name":"run_show_command","input":{"command":"show running-config","reason":"x"}}]'
  // The model quotes device text that ends with a block: mid-line, or behind a quote marker.
  expect(parseToolReply('The interface description on the device reads:\n> ' + fence(call), tools)).toBeNull()
  expect(parseToolReply('the banner says ' + fence(call), tools)).toBeNull()
  // An earlier (quoted) opener and a real final block: more than one opener is a plain answer.
  expect(parseToolReply('quoted:\n' + fence(call) + '\nnow mine:\n' + fence('[{"name":"run_show_command","input":{"command":"show clock","reason":"x"}}]'), tools)).toBeNull()
  expect(parseToolReply('see ```' + TOOL_FENCE + ' above\n' + fence(call), tools)).toBeNull()
  // Lookalike info strings and text after the block.
  expect(parseToolReply('```' + TOOL_FENCE + '2\n' + call + '\n```', tools)).toBeNull()
  expect(parseToolReply('```' + TOOL_FENCE.toUpperCase() + '\n' + call + '\n```', tools)).toBeNull()
  expect(parseToolReply(fence(call) + '\nthanks', tools)).toBeNull()
  // A block nested in a longer fence (the model showing the protocol) fails closed: invalid, nothing runs.
  const nested = parseToolReply('Here is what the protocol looks like:\n````text\n' + fence(call) + '\n````', tools)!
  expect(nested.calls).toHaveLength(1)
  expect(nested.calls[0]!.invalid).toBeTruthy()
  // CRLF line ends and trailing whitespace still parse.
  expect(parseToolReply('ok\r\n```' + TOOL_FENCE + ' \r\n' + call + '\r\n```  \n', tools)!.calls[0]).toMatchObject({ name: 'run_show_command' })
  // 2 MiB of openers that never close, and of whitespace runs: well under a second each.
  for (const s of [('```' + TOOL_FENCE + '\n').repeat(Math.floor((2 << 20) / (TOOL_FENCE.length + 4))) + 'x', ' \t'.repeat(1 << 20) + 'x', ('```' + TOOL_FENCE + '\n').repeat(90_000) + '```']) {
    const t0 = performance.now()
    parseToolReply(s, tools)
    expect(performance.now() - t0).toBeLessThan(500)
  }
})

it('Copilot: offers the device tools, returns the calls, and sends results back paired with their call', async () => {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'netaira-account-tools-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const settings = new SettingsService(new Repo(db), key)
  await settings.saveAccountProfile('copilot', Buffer.from(JSON.stringify({ 'config.json': '{}' })))
  const prompts: string[] = []
  const replies = ['Checking.\n' + fence('[{"name":"run_show_command","input":{"command":"get system status","reason":"Release"}}]'), 'It runs FortiOS 7.4.13.']
  const accounts = new AccountClients(root, settings, async (_bin, args, opts) => {
    if (args.includes('--usage-output-file')) await writeFile(args[args.indexOf('--usage-output-file') + 1]!, '{}')
    prompts.push(opts.input!)
    expect(args.join(' ')).toContain('--output-format json')
    return JSON.stringify({ type: 'assistant.message', data: { content: replies.shift()! } })
  }, async () => 'official-test-client')
  try {
    const provider = accounts.adapter('copilot')
    const base = { system: 'Inspect the device', signal: new AbortController().signal, tools: DEVICE_TOOL_SPECS, onThinking: () => {} }
    let shown = ''
    const first = await provider.turn({ ...base, onText: t => { shown += t }, messages: [{ role: 'user', parts: [{ type: 'text', text: 'What does it run?' }] }] })
    expect(first.stop).toBe('tool_use')
    expect(shown).toBe('Checking.\n')
    const call = first.message.parts.find(p => p.type === 'tool_call')!
    expect(call).toMatchObject({ name: 'run_show_command', input: { command: 'get system status' } })
    const section = (prompt: string, title: string) => JSON.parse(prompt.split('\n' + title + '\n')[1]!.split('\n')[0]!)
    expect(prompts[0]).toContain('Inspect the device')
    expect(prompts[0]!.trimEnd().endsWith('final answer in plain text.')).toBe(true)
    expect(section(prompts[0]!, 'TOOLS (JSON)').map((t: { name: string }) => t.name)).toEqual(DEVICE_TOOL_SPECS.map(t => t.name))
    const id = (call as { id: string }).id
    const second = await provider.turn({ ...base, onText: () => {}, messages: [
      { role: 'user', parts: [{ type: 'text', text: 'What does it run?' }] },
      first.message,
      { role: 'user', parts: [{ type: 'tool_result', id, content: 'Version: FortiGate v7.4.13' }] }
    ] })
    expect(second).toMatchObject({ stop: 'end', message: { parts: [{ type: 'text', text: 'It runs FortiOS 7.4.13.' }] } })
    const conv = section(prompts[1]!, 'CONVERSATION (JSON, oldest first; the last user message is the one to act on)')
    expect(conv[1].parts.at(-1)).toMatchObject({ call: id, tool: 'run_show_command' })
    expect(conv[2].parts[0]).toEqual({ result_of: id, result: 'Version: FortiGate v7.4.13' })
  } finally { accounts.close(); db.close(); await rm(root, { recursive: true, force: true }) }
})

it('ChatGPT and Copilot read no images: a question with one never reaches the client', async () => {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'netaira-account-images-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const settings = new SettingsService(new Repo(db), key)
  let runs = 0
  const accounts = new AccountClients(root, settings, async () => (runs++, JSON.stringify({ type: 'assistant.message', data: { content: 'never' } })), async () => 'official-test-client')
  // A 1x1 PNG.
  const image = checkImage({ mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' })
  try {
    for (const id of ['chatgpt', 'copilot'] as const) {
      const provider = accounts.adapter(id, { model: 'gpt-6-luna' })
      expect(provider.capabilities?.vision).toBe(false)
      const conv: Conversation = { messages: [] }
      const loop = new AgentLoop(conv, { provider: async () => provider, system: () => 's', tools: { specs: [], call: async () => ({ text: '' }) }, emit: () => {} })
      const done = await loop.run({ text: 'what is in this screenshot?', images: [image] }, { runId: id, signal: new AbortController().signal })
      expect(done.error).toBe("gpt-6-luna can't read images. Pick a model that can, or remove the image.")
      expect(conv.messages).toEqual([])
    }
    expect(runs).toBe(0)
  } finally { accounts.close(); db.close(); await rm(root, { recursive: true, force: true }) }
})

it('ChatGPT: Codex runs locked down, offers the device tools through the protocol, and sends results back', async () => {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'netaira-account-codex-tools-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const settings = new SettingsService(new Repo(db), key)
  await settings.saveAccountProfile('chatgpt', Buffer.from(JSON.stringify({ 'auth.json': '{}' })))
  const prompts: string[] = []
  const replies = ['Checking the release.\n' + fence('[{"name":"run_show_command","input":{"command":"show version","reason":"Release"}}]'), 'It runs IOS XE 17.9.4.']
  const codex = fakeCodexServer(({ prompt, emit, done }) => {
    prompts.push(prompt)
    const text = replies.shift()!
    // The answer streams in small pieces, the tool block included.
    for (let i = 0; i < text.length; i += 7) emit('item/agentMessage/delta', { itemId: 'm', delta: text.slice(i, i + 7) })
    emit('item/completed', { item: { id: 'm', type: 'agentMessage', text } })
    emit('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 40, outputTokens: 9 } } })
    done()
  })
  const accounts = new AccountClients(root, settings, async () => { throw new Error('turns never use codex exec') }, async () => 'official-test-client', codex.serve)
  try {
    const provider = accounts.adapter('chatgpt')
    expect(provider.capabilities).toMatchObject({ tools: true, fleet: false, maxContext: 64_000 })
    const base = { system: 'Inspect the device', signal: new AbortController().signal, tools: DEVICE_TOOL_SPECS, onThinking: () => {} }
    let shown = ''
    const first = await provider.turn({ ...base, onText: t => { shown += t }, messages: [{ role: 'user', parts: [{ type: 'text', text: 'What does it run?' }] }] })
    expect(first).toMatchObject({ stop: 'tool_use', usage: { inputTokens: 40, outputTokens: 9 } })
    expect(shown).toBe('Checking the release.\n')
    const call = first.message.parts.find(p => p.type === 'tool_call') as { id: string; name: string; input: unknown; invalid?: string }
    expect(call).toMatchObject({ name: 'run_show_command', input: { command: 'show version' } })
    expect(call.invalid).toBeUndefined()
    // The brief comes first in plain text: the device tools, and an explicit "your own tools are off".
    expect(prompts[0]).toMatch(/^You are running inside Netaira, not as a coding agent\./)
    expect(prompts[0]).toContain('TOOLS (JSON)')
    const second = await provider.turn({ ...base, onText: () => {}, messages: [
      { role: 'user', parts: [{ type: 'text', text: 'What does it run?' }] },
      first.message,
      { role: 'user', parts: [{ type: 'tool_result', id: call.id, content: 'Cisco IOS XE Software, Version 17.09.04' }] }
    ] })
    expect(second).toMatchObject({ stop: 'end', message: { parts: [{ type: 'text', text: 'It runs IOS XE 17.9.4.' }] } })
    expect(prompts[1]).toContain(JSON.stringify({ result_of: call.id, result: 'Cisco IOS XE Software, Version 17.09.04' }))
  } finally { accounts.close(); db.close(); await rm(root, { recursive: true, force: true }) }
})

it.each([['exec', codexFlags], ['app-server', codexServerFlags]] as const)('ChatGPT: Codex %s starts with its own shell, files, network, browsers, apps and agents switched off', (mode, flags) => {
  const disabled = flags.flatMap((f, i) => flags[i - 1] === '--disable' ? [f] : [])
  for (const f of ['shell_tool', 'unified_exec', 'plugins', 'hooks', 'browser_use', 'browser_use_external', 'computer_use', 'apps', 'image_generation', 'view_image', 'goals', 'multi_agent', 'multi_agent_v2']) expect(disabled).toContain(f)
  for (const c of ['default_permissions="netaira"', 'permissions.netaira.filesystem={":root"="deny"}', 'permissions.netaira.network.enabled=false', 'approval_policy="never"', 'web_search="disabled"', 'forced_login_method="chatgpt"']) {
    expect(flags[flags.indexOf(c) - 1]).toBe('-c')
  }
  expect(flags).not.toContain('--dangerously-bypass-approvals-and-sandbox')
  expect(flags.some(f => /danger-full-access|workspace-write|--sandbox|^-s$|--full-auto|--yolo/.test(f))).toBe(false)
  if (mode === 'exec') {
    expect(flags).toContain('--ignore-user-config')
    expect(flags).toContain('--ephemeral')
    expect(flags.at(-1)).toBe('-')
  } else {
    // The same lockdown as exec, flag for flag, plus the reasoning summary.
    expect(flags.slice(0, 3)).toEqual(['app-server', '--listen', 'stdio://'])
    expect(flags.slice(3, -2)).toEqual(codexFlags.slice(6, -1))
    expect(flags.slice(-2)).toEqual(['-c', 'model_reasoning_summary="detailed"'])
  }
})

it('ChatGPT: a turn in which Codex ran a tool of its own is discarded, not answered', () => {
  const ok = [{ type: 'item.completed', item: { type: 'agent_message', text: 'Fine.' } }, { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }]
  const out = (events: unknown[]) => events.map(e => JSON.stringify(e)).join('\n')
  expect(codexAnswer(out(ok))).toEqual({ answer: 'Fine.', usage: { inputTokens: 1, outputTokens: 2 } })
  // Text-only items pass: reasoning, a plan, Codex's own warnings.
  expect(codexAnswer(out([{ type: 'item.completed', item: { type: 'error', message: 'Model metadata not found' } }, { type: 'item.updated', item: { type: 'todo_list', items: [] } }, ...ok])).answer).toBe('Fine.')
  for (const kind of ['command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'collab_tool_call', 'something_new']) {
    for (const phase of ['item.started', 'item.completed']) {
      expect(() => codexAnswer(out([{ type: phase, item: { id: 'x', type: kind } }, ...ok])), `${phase} ${kind}`).toThrow(/own tools/)
    }
  }
  expect(() => codexAnswer(out([{ type: 'item.started', item: {} }, ...ok]))).toThrow(/own tools/)
  expect(() => codexAnswer(out([ok[0]!]))).toThrow(/did not finish/)
  expect(() => codexAnswer('not json')).toThrow(/unreadable/)
})

it('finds the Copilot CLI that `gh copilot` downloaded into GitHub CLI’s data folder', async () => {
  const { clientCandidates } = await import('../src/main/llm/account-clients')
  const mac = clientCandidates('copilot', 'darwin', 'arm64', { PATH: '/usr/bin:/bin' }, '/Users/eng')
  expect(mac.slice(0, 2)).toEqual(['/usr/bin/copilot', '/bin/copilot'])
  expect(mac).toContain('/opt/homebrew/bin/copilot')
  expect(mac.at(-1)).toBe('/Users/eng/.local/share/gh/copilot/copilot')
  const xdg = clientCandidates('copilot', 'linux', 'x64', { PATH: '', XDG_DATA_HOME: '/data' }, '/home/eng')
  expect(xdg.slice(-2)).toEqual(['/data/gh/copilot/copilot', '/home/eng/.local/share/gh/copilot/copilot'])
  expect(clientCandidates('chatgpt', 'darwin', 'arm64', { PATH: '' }, '/Users/eng').some(p => p.includes('/gh/'))).toBe(false)
  const win = clientCandidates('copilot', 'win32', 'x64', { PATH: 'C:\\Tools', LOCALAPPDATA: 'C:\\Users\\eng\\AppData\\Local' }, 'C:\\Users\\eng')
  expect(win[0]).toBe('C:\\Tools\\copilot.exe')
  expect(win.at(-1)).toBe('C:\\Users\\eng\\AppData\\Local\\GitHub CLI\\copilot\\copilot.exe')
  // A relative XDG_DATA_HOME is ignored, like a relative PATH entry.
  expect(clientCandidates('copilot', 'linux', 'x64', { PATH: 'bin', XDG_DATA_HOME: 'data' }, '/h').some(p => !p.startsWith('/'))).toBe(false)
})

// Security review 1.5 M9: on Windows a drive-less rooted folder (`\usr\local\bin`) is creatable by
// another local user on the current drive, and a UNC path is another machine.
it('on Windows, looks only in drive-letter folders (no POSIX folders, no drive-less or UNC paths)', async () => {
  const { clientCandidates } = await import('../src/main/llm/account-clients')
  for (const id of ['chatgpt', 'copilot'] as const) {
    const env = { PATH: 'C:\\Windows\\System32;\\tools;\\\\server\\share\\bin;D:/bin', LOCALAPPDATA: 'C:\\Users\\eng\\AppData\\Local', XDG_DATA_HOME: '\\\\server\\data' }
    const c = clientCandidates(id, 'win32', 'x64', env, 'C:\\Users\\eng')
    expect(c.length).toBeGreaterThan(0)
    for (const p of c) expect(p, p).toMatch(/^[A-Za-z]:[\\/]/)
    expect(c.some(p => p.includes('usr') || p.includes('homebrew'))).toBe(false)
    expect(c.some(p => p.startsWith('D:'))).toBe(true)
  }
  const gh = clientCandidates('copilot', 'win32', 'x64', { PATH: 'C:\\Windows\\System32', LOCALAPPDATA: 'C:\\Users\\eng\\AppData\\Local' }, 'C:\\Users\\eng')
  expect(gh).toContain('C:\\Users\\eng\\AppData\\Local\\GitHub CLI\\copilot\\copilot.exe')
  // Off Windows the usual install folders are still searched.
  expect(clientCandidates('chatgpt', 'linux', 'x64', { PATH: '' }, '/home/eng')).toContain('/usr/local/bin/codex')
})
