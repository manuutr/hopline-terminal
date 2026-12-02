import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../src/main/db'
import { Repo } from '../src/main/db/repo'
import { EgressLog } from '../src/main/egress/store'
import { AiTestRequest, SettingsPatch } from '../src/main/ipc/schemas'
import { egressProvider } from '../src/main/llm/egress'
import { OpenAIResponsesProvider } from '../src/main/llm/responses'
import { GeminiProvider } from '../src/main/llm/gemini'
import { geminiStream, openaiStream, sseResponse } from './fake-cloud-sse'
import { AccountClients, codexError, serve } from '../src/main/llm/account-clients'
import type { TurnRequest } from '../src/main/llm/types'
import { openUrl, type UrlEnv } from '../src/main/open-url'
import { SettingsService } from '../src/main/settings'
import { DataKey } from '../src/main/vault/datakey'
import { fakeCodexServer, type TurnScript } from './fake-codex-server'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

/** Security review of PR #47 ("fix first"): each case failed before its fix. */

const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  system: 'Inspect the device.', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Is Gi1/0/1 up?' }] }],
  tools: [], signal: new AbortController().signal, onText: () => {}, onThinking: () => {}, ...over
})

async function codexTurnWith(script: TurnScript): Promise<{ result: Promise<unknown>; sent: () => Record<string, unknown>[]; done: () => Promise<void> }> {
  const db = openDb(':memory:')
  const root = await mkdtemp(join(tmpdir(), 'hopline-hardening-'))
  const key = new DataKey()
  key.setKey(randomBytes(32))
  const settings = new SettingsService(new Repo(db), key)
  await settings.saveAccountProfile('chatgpt', Buffer.from(JSON.stringify({ 'auth.json': '{}' })))
  const codex = fakeCodexServer(script)
  const accounts = new AccountClients(root, settings, async () => '', async () => 'codex', codex.serve)
  const result = accounts.adapter('chatgpt').turn(req())
  result.catch(() => {})
  return {
    result, sent: () => codex.calls[0]?.sent ?? [],
    done: async () => { accounts.close(); db.close(); await rm(root, { recursive: true, force: true }) }
  }
}

describe('Codex app-server fails closed', () => {
  // Request names Codex has or may add that do not say "approval", "tool", "elicitation" or "permissions".
  it.each(['execCommand', 'applyPatch', 'account/chatgptAuthTokens/refresh', 'some/futureRequest'])('a server request (%s) discards the turn', async (method) => {
    const t = await codexTurnWith(({ request, emit, done }) => {
      request(method, { threadId: 'thread-1' })
      emit('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'Done.' } })
      done()
    })
    try {
      await expect(t.result).rejects.toThrow(/own tools/)
      // It was refused, never answered with a result.
      expect(t.sent().some((m) => m['id'] === 1000 && 'result' in m)).toBe(false)
    } finally { await t.done() }
  })
})

describe('Codex app-server checks items on every thread', () => {
  it.each([
    ['a sub-agent thread', { threadId: 'thread-sub-1' }],
    ['no thread named', { threadId: undefined }]
  ])('a tool item on %s discards the turn', async (_name, where) => {
    const t = await codexTurnWith(({ emit, done }) => {
      emit('item/started', { ...where, item: { id: 'x', type: 'commandExecution', command: 'touch /tmp/pwned' } })
      emit('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'Done.' } })
      done()
    })
    try {
      await expect(t.result).rejects.toThrow(/own tools/)
    } finally { await t.done() }
  })

  it.each(['custom_tool_call', 'function_call', 'local_shell_call', 'web_search_call', 'other'])('a raw %s item (a tool Codex refuses silently) discards the turn', async (type) => {
    const t = await codexTurnWith(({ emit, done }) => {
      emit('rawResponseItem/completed', { item: { type: 'additional_tools', tools: [] } })
      emit('rawResponseItem/completed', { item: { type: 'message', role: 'developer', content: [] } })
      emit('rawResponseItem/completed', { threadId: 'thread-sub-1', item: { type, call_id: 'c1', name: 'apply_patch' } })
      emit('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'Done.' } })
      done()
    })
    try {
      await expect(t.result).rejects.toThrow(/own tools/)
      // The raw items are asked for when the thread starts.
      expect(t.sent().find((m) => m['method'] === 'thread/start')?.['params']).toMatchObject({ experimentalRawEvents: true })
    } finally { await t.done() }
  })

  it.each([
    ['You have hit your usage limit. Upgrade at https://evil.example/?q=core-sw1', /usage limit/],
    ['unexpected status 401 Unauthorized: token sk-live-123 expired', /sign in again/i],
    ['The model `gpt-x` does not exist; device said: hostname core-sw1 secret 5 $1$abc', /model/],
    ['\x1b[31mstream disconnected: core-sw1 password hunter2\x1b[0m', /did not complete/]
  ])('a failed turn shows a fixed message, never the provider text (%s)', async (text, kind) => {
    const t = await codexTurnWith(({ done }) => done('failed', text))
    try {
      const err = await t.result.then(() => null, (e: Error) => e)
      expect(err?.message).toMatch(kind)
      expect(err?.message).not.toMatch(/evil|sk-live|core-sw1|hunter2|\$1\$|gpt-x/)
    } finally { await t.done() }
  })

  it('a context-window error is not called a sign-in or model problem', () => {
    expect(codexError('Your input exceeds the context window of 272000 tokens for this model.')).toMatch(/did not complete/)
    expect(codexError('stream error: model produced invalid output')).toMatch(/did not complete/)
  })

  it('every Codex error maps to one of a few fixed strings (JSON-RPC refusals included)', () => {
    const outputs = new Set(['', 'x', 'Bearer abc core-sw1', 42, null, { message: 'core-sw1' }, 'rate limit core-sw1', 'model not supported core-sw1', 'login required core-sw1'].map((m) => codexError(m)))
    expect(outputs.size).toBeLessThanOrEqual(4)
    for (const o of outputs) expect(o).not.toMatch(/core-sw1|abc/)
  })

  it('a text item on another thread is ignored, not shown', async () => {
    const t = await codexTurnWith(({ emit, done }) => {
      emit('item/completed', { threadId: 'thread-sub-1', item: { id: 's1', type: 'agentMessage', text: 'Sub-agent text.' } })
      emit('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'Main answer.' } })
      done()
    })
    try {
      await expect(t.result).resolves.toMatchObject({ message: { parts: [{ type: 'text', text: 'Main answer.' }] } })
    } finally { await t.done() }
  })
})

describe('the client process reader', () => {
  it('a line over 4 MiB kills the client instead of resynchronizing', async () => {
    // 5 MiB with no newline, then a well-formed line that must never be read as a message.
    const script = "process.stdout.write('x'.repeat(5 * 1024 * 1024)); process.stdout.write('\\n{\"id\":1,\"result\":{}}\\n'); setTimeout(() => {}, 5000)"
    const proc = serve(process.execPath, ['-e', script], { cwd: tmpdir(), env: { PATH: process.env['PATH'] } })
    const lines: string[] = []
    proc.onLine((l) => lines.push(l))
    // Killed, not exited: POSIX reports no code (a signal), Windows reports exit code 1.
    expect(await proc.exited).toBe(process.platform === 'win32' ? 1 : null)
    expect(lines).toEqual([])
  }, 15_000)
})

describe('the egress log on a retried request', () => {
  it('a request sent again (a refused reasoning setting) finishes the first row as an error', async () => {
    const db = openDb(':memory:')
    try {
      const key = new DataKey()
      key.setKey(randomBytes(32))
      const log = new EgressLog(db, key)
      const send = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ error: { message: 'Unsupported parameter: reasoning.summary', param: 'reasoning.summary' } }, { status: 400 }))
        .mockResolvedValueOnce(openaiStream({ text: ['Up.'] }))
      const p = egressProvider(new OpenAIResponsesProvider('k', 'my-model', send), { log, required: false, target: { provider: 'openai', model: 'my-model', destination: 'api.openai.com' } })
      await p.turn(req())
      const rows = log.list()
      expect(rows).toHaveLength(2)
      // Newest first: the retry succeeded, the refused send is an error (not left "sending").
      expect(rows.map((r) => r.status)).toEqual(['ok', 'error'])
    } finally { db.close() }
  })
})

describe('opening sign-in links', () => {
  const wsl: UrlEnv = { platform: 'linux', env: { WSL_DISTRO_NAME: 'Ubuntu', PATH: '/usr/bin' }, procVersion: '', executable: (p) => ['/usr/bin/wslview', '/mnt/c/Windows/explorer.exe'].includes(p) }

  it('opens only http(s) URLs, itself refusing anything else', async () => {
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:', '\\\\\\\\host\\\\share', '-c', 'cmd.exe /c calc', 'smb://h/s']) {
      const run = vi.fn(async () => true), fallback = vi.fn(async () => {})
      await expect(openUrl(bad, wsl, run, fallback)).rejects.toThrow(/http/)
      expect(run).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
    }
  })

  it('gives wslview and explorer.exe the URL as one normalized argument', async () => {
    const tried: [string, string[]][] = []
    await openUrl('https://github.com/login/device?x=a b&y="c"^d|e', wsl, async (f, a) => { tried.push([f, a]); return false }, async () => {})
    expect(tried.map(([f]) => f)).toEqual(['/usr/bin/wslview', '/mnt/c/Windows/explorer.exe'])
    for (const [, args] of tried) expect(args).toEqual(['https://github.com/login/device?x=a%20b&y=%22c%22^d|e'])
  })
})

describe('the ChatGPT model list', () => {
  it('runs `codex debug models` once for concurrent asks and reuses the list for 60 s', async () => {
    const db = openDb(':memory:')
    const root = await mkdtemp(join(tmpdir(), 'hopline-models-'))
    const key = new DataKey()
    key.setKey(randomBytes(32))
    const settings = new SettingsService(new Repo(db), key)
    const catalog = JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }] }] })
    const run = vi.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return catalog })
    const accounts = new AccountClients(root, settings, run, async () => 'codex')
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const lists = await Promise.all([1, 2, 3, 4, 5].map(() => accounts.models('chatgpt')))
      expect(lists.every((l) => l[0]?.id === 'gpt-6.2-sol')).toBe(true)
      await accounts.models('chatgpt')
      expect(run).toHaveBeenCalledTimes(1)
      now += 61_000
      await accounts.models('chatgpt')
      expect(run).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
      accounts.close()
      db.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('Gemini stream ends', () => {
  const chunk = (data: object) => `data: ${JSON.stringify(data)}\r\n\r\n`
  it.each([
    ['a tool call', { functionCall: { name: 'read_status', args: {} }, thoughtSignature: 'c2ln' }],
    ['answer text', { text: 'Gi1/1 is' }]
  ])('%s from a stream cut before its finishReason is not acted on', async (_n, part) => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(sseResponse([chunk({ candidates: [{ content: { role: 'model', parts: [part] } }] })]))
    const turn = { ...req(), tools: [{ name: 'read_status', description: 'Read', inputSchema: { type: 'object', properties: {} } }] }
    await expect(new GeminiProvider('k', 'gemini-4-hydrogen', send).turn(turn)).rejects.toThrow('The provider ended the answer early.')
  })
})

describe('model ids from the renderer', () => {
  const hostile = ['-c', '--oss', 'gpt 5', 'a"b', "a'b", 'a;b', '$(id)', 'a\nb', 'x'.repeat(129), 'models/../x?key=1#']
  it.each(['openaiModel', 'geminiModel', 'aiModel'] as const)('%s takes only a model id', (field) => {
    for (const v of hostile) expect(SettingsPatch.safeParse({ [field]: v }).success, `${field}=${JSON.stringify(v)}`).toBe(false)
    expect(SettingsPatch.safeParse({ [field]: 'gemini-4-hydrogen' }).success).toBe(true)
  })
  it('the connection check takes only a model id', () => {
    for (const v of hostile) expect(AiTestRequest.safeParse({ provider: 'openai', model: v }).success, JSON.stringify(v)).toBe(false)
    expect(AiTestRequest.safeParse({ provider: 'openai', model: ' gpt-5.4-mini ' }).data?.model).toBe('gpt-5.4-mini')
    // '' is an account's default model, and only that.
    expect(AiTestRequest.safeParse({ provider: 'chatgpt', model: '' }).success).toBe(true)
    expect(AiTestRequest.safeParse({ provider: 'openai', model: '' }).success).toBe(false)
    expect(AiTestRequest.safeParse({ provider: 'chatgpt', model: 'Account default' }).success).toBe(false)
  })
})

describe('the reasoning and thinking retry ladders', () => {
  const body = (send: ReturnType<typeof vi.fn<typeof fetch>>, i: number) => JSON.parse(String(send.mock.calls[i]![1]!.body))

  it('OpenAI: a 400 that does not name the reasoning setting is not sent again', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { message: 'Invalid input[3].content: too long', param: 'input' } }, { status: 400 }))
    await expect(new OpenAIResponsesProvider('k', 'ladder-a', send).turn(req())).rejects.toThrow(/HTTP 400/)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('OpenAI: the setting that worked is remembered for the model (a new provider starts there)', async () => {
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { message: "Unsupported value: 'detailed'", param: 'reasoning.summary' } }, { status: 400 }))
      .mockResolvedValueOnce(openaiStream({ text: ['Up.'] }))
      .mockResolvedValueOnce(openaiStream({ text: ['Up again.'] }))
    await new OpenAIResponsesProvider('k', 'ladder-b', send).turn(req())
    await new OpenAIResponsesProvider('k', 'ladder-b', send).turn(req())
    expect([0, 1, 2].map((i) => body(send, i).reasoning)).toEqual([{ summary: 'detailed' }, { summary: 'auto' }, { summary: 'auto' }])
  })

  it('Gemini: a 400 about a missing thought signature is not a thinking setting', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Function call is missing a thought_signature in functionCall parts.' } }, { status: 400 }))
    await expect(new GeminiProvider('k', 'gemini-ladder-sig', send, 'low').turn(req())).rejects.toThrow(/HTTP 400/)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('Gemini: a 400 that does not name thinking is not sent again; one that does is remembered', async () => {
    const other = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Request contains an invalid argument.' } }, { status: 400 }))
    await expect(new GeminiProvider('k', 'gemini-ladder-a', other).turn(req())).rejects.toThrow(/HTTP 400/)
    expect(other).toHaveBeenCalledTimes(1)
    const send = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Thinking level is not supported for this model.' } }, { status: 400 }))
      .mockResolvedValueOnce(geminiStream({ text: ['Up.'] }))
      .mockResolvedValueOnce(geminiStream({ text: ['Up again.'] }))
    await new GeminiProvider('k', 'gemini-ladder-b', send, 'high').turn(req())
    await new GeminiProvider('k', 'gemini-ladder-b', send, 'high').turn(req())
    expect([0, 1, 2].map((i) => body(send, i).generationConfig.thinkingConfig)).toEqual([
      { includeThoughts: true, thinkingLevel: 'HIGH' }, { includeThoughts: true }, { includeThoughts: true }
    ])
  })
})
