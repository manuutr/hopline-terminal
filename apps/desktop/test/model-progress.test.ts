import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountModel, effortFor, isModelId, modelFor } from '@shared/providers'
import { ANTHROPIC_MODELS, type Settings } from '@shared/types'
import { openDb } from '../src/main/db'
import { Repo } from '../src/main/db/repo'
import { AccountClients, AnswerStream, accountArgs, codexServerFlags, codexModels, CLIENT_MAX_THINKING, JsonlProgress, TOOL_FENCE } from '../src/main/llm/account-clients'
import { fakeCodexServer, thinkThenAnswer } from './fake-codex-server'
import { anthropicDrivable, AnthropicProvider } from '../src/main/llm/anthropic'
import { AiService } from '../src/main/llm/service'
import { ChatCompletionsProvider } from '../src/main/llm/chat-completions'
import { ollamaThink, OllamaProvider } from '../src/main/llm/ollama'
import { safeProvider } from '../src/main/llm/safe'
import { NetworkPrivacy } from '../src/main/llm/network-privacy'
import type { TurnRequest } from '../src/main/llm/types'
import { AgentLoop } from '../src/main/agent/loop'
import { ModelId, SettingsPatch } from '../src/main/ipc/schemas'
import { SettingsService } from '../src/main/settings'
import { DataKey } from '../src/main/vault/datakey'
import { isWsl, openUrl, urlOpeners, type UrlEnv } from '../src/main/open-url'
import { liveVerb, nextPhase, runSummary, silenceText, watchSilence, SILENCE_MS } from '../src/renderer/src/features/ai/status'
import { DEVICE_TOOL_SPECS } from '../src/main/agent/device-tools'
import { fakeAnthropic, fakeOllama } from './fake-llm'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: { openExternal: vi.fn() } }))

const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  system: 'Inspect the device.', messages: [{ role: 'user', parts: [{ type: 'text', text: 'Is Gi1/0/1 up?' }] }],
  tools: [], signal: new AbortController().signal, onText: () => {}, onThinking: () => {}, ...over
})

// A model value that tries to become a flag, a second argument, or a TOML injection.
const HOSTILE = ['-c', '--dangerously-bypass-approvals-and-sandbox', '-m', 'gpt-6 --oss', 'a b', 'x"y', "x'y", 'a=b', 'a;rm -rf /', '$(id)', 'a\nb', '`id`', '', ' gpt', 'gpt\t', '-', '--', 'x'.repeat(129)]

describe('model ids', () => {
  it('accepts real model names and refuses anything that could be read as a flag or break out', () => {
    for (const ok of ['gpt-6.2-sol', 'claude-opus-5-5', 'gemini-4-hydrogen', 'qwen3:8b', 'hf.co/org/model:Q4_K_M', 'gpt-oss:20b', 'o4', 'model@latest', 'a+b']) {
      expect(isModelId(ok), ok).toBe(true)
      expect(ModelId.safeParse(ok).success).toBe(true)
    }
    for (const bad of HOSTILE) {
      expect(isModelId(bad), JSON.stringify(bad)).toBe(false)
      expect(ModelId.safeParse(bad).success).toBe(false)
    }
  })

  it('settings refuse a hostile account model, an unknown effort and unknown providers', () => {
    expect(SettingsPatch.safeParse({ accountModels: { chatgpt: 'gpt-6.2-sol', copilot: '' } }).success).toBe(true)
    expect(SettingsPatch.safeParse({ aiEffort: { chatgpt: 'low', anthropic: 'default', ollama: 'high' } }).success).toBe(true)
    for (const bad of [{ accountModels: { chatgpt: '-c' } }, { accountModels: { chatgpt: 'x y' } }, { accountModels: { evil: 'gpt' } }, { aiEffort: { chatgpt: 'ultra' } }, { aiEffort: { chatgpt: 'max' } }, { aiEffort: { nope: 'low' } }]) {
      expect(SettingsPatch.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('reads the selection from settings, ignoring a stored value that is not a model id', () => {
    const s = { aiProvider: 'chatgpt', accountModels: { chatgpt: 'gpt-6.2-sol', copilot: '-c' }, aiEffort: { chatgpt: 'low', copilot: 'default' } } as unknown as Settings
    expect(accountModel('chatgpt', s)).toBe('gpt-6.2-sol')
    expect(accountModel('copilot', s)).toBe('')
    expect(modelFor('copilot', s)).toBe('Account default')
    expect(effortFor('chatgpt', s)).toBe('low')
    expect(effortFor('copilot', s)).toBeUndefined()
  })
})

describe('client arguments', () => {
  it('Codex: the app-server with every lockdown flag; the model and effort never reach the command line', () => {
    const args = accountArgs('chatgpt', { model: 'gpt-6.2-sol', effort: 'low' }, '/u')
    expect(args).toEqual(codexServerFlags)
    expect(args.join(' ')).not.toMatch(/gpt-6\.2-sol|effort/)
    expect(accountArgs('chatgpt', { model: '' }, '/u')).toEqual(codexServerFlags)
  })

  it('Copilot: --model and --effort after the deny flags, the usage file last', () => {
    expect(accountArgs('copilot', { model: 'claude-sonnet-5-5', effort: 'high' }, '/tmp/u.json').slice(-4)).toEqual(['--model=claude-sonnet-5-5', '--effort=high', '--usage-output-file', '/tmp/u.json'])
    expect(accountArgs('copilot', { model: '' }, '/u')).toContain('--available-tools=')
  })

  it.each(['chatgpt', 'copilot'] as const)('%s refuses a hostile model or effort before any process starts', (id) => {
    for (const model of HOSTILE.filter(Boolean)) expect(() => accountArgs(id, { model }, '/u'), model).toThrow(/not valid/)
    expect(() => accountArgs(id, { model: '', effort: 'max' as never }, '/u')).toThrow(/not valid/)
    expect(() => accountArgs(id, { model: '', effort: 'low"\n-c x' as never }, '/u')).toThrow(/not valid/)
  })
})

describe('JSONL progress', () => {
  const collect = (id: 'chatgpt' | 'copilot') => {
    const out = { activity: 0, thinking: [] as string[] }
    const p = new JsonlProgress(id, { activity: () => out.activity++, thinking: (t) => out.thinking.push(t) })
    return { p, out }
  }

  it('Codex: reassembles lines split anywhere and streams each reasoning item once', () => {
    const { p, out } = collect('chatgpt')
    const text = [
      { type: 'thread.started', thread_id: 't' }, { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: '**Checking the port**\n\nLooking at Gi1/0/1.' } },
      { type: 'item.completed', item: { id: 'r2', type: 'reasoning', text: 'It is err-disabled.' } },
      { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'The port is err-disabled.' } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }
    ].map((e) => JSON.stringify(e)).join('\n') + '\n'
    for (let i = 0; i < text.length; i += 7) p.push(text.slice(i, i + 7))
    expect(out.thinking.join('')).toBe('**Checking the port**\n\nLooking at Gi1/0/1.\n\nIt is err-disabled.')
    expect(out.activity).toBe(6)
    expect(p.model).toBeUndefined()
  })

  it('Copilot: reasoning deltas and whole reasoning, and the model it reports', () => {
    const { p, out } = collect('copilot')
    const lines = [
      { type: 'session.start', data: { selectedModel: 'claude-sonnet-5-5' } },
      { type: 'assistant.reasoning_delta', data: { reasoningId: 'a', deltaContent: 'Reading ' } },
      { type: 'assistant.reasoning_delta', data: { reasoningId: 'a', deltaContent: 'the table.' } },
      // The whole item after its deltas adds nothing new.
      { type: 'assistant.reasoning', data: { reasoningId: 'a', content: 'Reading the table.' } },
      { type: 'assistant.usage', data: { model: 'gpt-6.2-sol' } },
      { type: 'assistant.message', data: { content: 'Up.', model: '--oss' } }
    ]
    p.push(lines.map((e) => JSON.stringify(e)).join('\n').slice(0, -3))
    p.push(lines.map((e) => JSON.stringify(e)).join('\n').slice(-3) + '\n')
    expect(out.thinking.join('')).toBe('Reading the table.')
    // A model name that is not a valid id is never kept.
    expect(p.model).toBe('gpt-6.2-sol')
  })

  it('caps reasoning per turn and ignores lines that are not JSON', () => {
    const { p, out } = collect('chatgpt')
    p.push('not json\n')
    p.push(JSON.stringify({ type: 'item.completed', item: { id: 'r', type: 'reasoning', text: 'x'.repeat(CLIENT_MAX_THINKING + 50) } }) + '\n')
    p.push(JSON.stringify({ type: 'item.completed', item: { id: 'r2', type: 'reasoning', text: 'more' } }) + '\n')
    expect(out.thinking.join('').length).toBe(CLIENT_MAX_THINKING)
    expect(out.activity).toBe(3)
  })

  it('reads the listed models of the Codex catalog with their effort levels', () => {
    const out = JSON.stringify({ models: [
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'max' }] },
      { slug: 'hidden', display_name: 'Hidden', visibility: 'hide', supported_reasoning_levels: [] },
      { slug: '-c', display_name: 'Evil', visibility: 'list' },
      { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'xhigh' }] }
    ] })
    expect(codexModels(out)).toEqual([
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'] },
      { id: 'gpt-5.5', label: 'GPT-5.5', efforts: ['medium'] }
    ])
    expect(codexModels('not json')).toEqual([])
  })

  it('marks a Codex model whose default reasoning summary is "none" as quiet', () => {
    const out = JSON.stringify({ models: [
      { slug: 'gpt-6.2-astra', display_name: 'GPT-6.2-Astra', visibility: 'list', default_reasoning_summary: 'none', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
      { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', default_reasoning_summary: 'auto', supported_reasoning_levels: [{ effort: 'low' }] }
    ] })
    expect(codexModels(out)).toEqual([
      { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: ['low', 'high'], quietThinking: true },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low'] }
    ])
  })
})

describe('subscription turns stream progress', () => {
  const fixture = async () => {
    const db = openDb(':memory:')
    const root = await mkdtemp(join(tmpdir(), 'netaira-progress-'))
    const key = new DataKey()
    key.setKey(randomBytes(32))
    const settings = new SettingsService(new Repo(db), key)
    await settings.saveAccountProfile('chatgpt', Buffer.from(JSON.stringify({ 'auth.json': '{}' })))
    return { db, root, settings, done: async () => { db.close(); await rm(root, { recursive: true, force: true }) } }
  }

  it('Codex app-server: reasoning summary deltas and the answer stream in order; model and effort travel as data', async () => {
    const f = await fixture()
    const codex = fakeCodexServer(thinkThenAnswer(['**Reading', ' the table**\n\n', 'Gi1/0/1 is ', 'err-disabled.'], ['Gi1/0/1 ', 'is err-', 'disabled.']))
    const debug: string[] = []
    const accounts = new AccountClients(f.root, f.settings, async () => { throw new Error('turns never use codex exec') }, async () => 'codex', codex.serve, (l) => debug.push(l))
    try {
      const events: string[] = []
      let activity = 0
      const provider = accounts.adapter('chatgpt', { model: 'gpt-6.2-sol', effort: 'medium' })
      expect(provider.selection).toEqual({ model: 'gpt-6.2-sol', effort: 'medium' })
      const r = await provider.turn(req({ onThinking: (t) => events.push('think:' + t), onText: (t) => events.push('text:' + t), onActivity: () => activity++ }))
      // Each delta reaches the panel as it arrives, reasoning first, in order.
      expect(events).toEqual([
        'think:**Reading', 'think: the table**\n\n', 'think:Gi1/0/1 is ', 'think:err-disabled.',
        'text:Gi1/0/1', 'text: is err-', 'text:disabled.'
      ])
      expect(r).toMatchObject({ stop: 'end', model: 'gpt-6.2-sol', usage: { inputTokens: 40, outputTokens: 9 }, message: { parts: [{ type: 'text', text: 'Gi1/0/1 is err-disabled.' }] } })
      expect(activity).toBeGreaterThanOrEqual(10)
      const call = codex.calls[0]!
      expect(call.args).toEqual(codexServerFlags)
      expect(call.args.join(' ')).not.toContain('gpt-6.2-sol')
      expect(call.sent.map((m) => m['method'])).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start'])
      expect(call.sent[2]!['params']).toMatchObject({ ephemeral: true, approvalPolicy: 'never', model: 'gpt-6.2-sol' })
      expect(call.sent[3]!['params']).toMatchObject({ effort: 'medium', summary: 'detailed' })
      // Diagnostics name the event and item types, never the text.
      expect(debug).toContain('[provider-event] chatgpt item/reasoning/summaryTextDelta')
      expect(debug).toContain('[provider-event] chatgpt item/started reasoning')
      expect(debug.join('\n')).not.toMatch(/err-disabled|Reading/)
    } finally {
      accounts.close()
      await f.done()
    }
  })

  it('Codex app-server: the account default names its model; the tool block never streams; a turn with no reasoning still answers', async () => {
    const f = await fixture()
    const fence = '```' + TOOL_FENCE + '\n[{"name":"run_show_command","input":{"command":"show clock","reason":"x"}}]\n```'
    const answer = 'Checking the clock.\n' + fence
    const codex = fakeCodexServer(({ emit, done }) => {
      for (let i = 0; i < answer.length; i += 3) emit('item/agentMessage/delta', { itemId: 'm', delta: answer.slice(i, i + 3) })
      emit('item/completed', { item: { id: 'm', type: 'agentMessage', text: answer } })
      done()
    }, { model: 'gpt-6.1-sol' })
    const accounts = new AccountClients(f.root, f.settings, async () => '', async () => 'codex', codex.serve)
    try {
      let shown = ''
      const thinking: string[] = []
      const r = await accounts.adapter('chatgpt').turn(req({ tools: DEVICE_TOOL_SPECS, onText: (t) => { shown += t }, onThinking: (t) => thinking.push(t) }))
      expect(shown).toBe('Checking the clock.\n')
      expect(thinking).toEqual([])
      expect(r).toMatchObject({ stop: 'tool_use', model: 'gpt-6.1-sol' })
      expect(codex.calls[0]!.sent[2]!['params']).not.toHaveProperty('model')
    } finally {
      accounts.close()
      await f.done()
    }
  })

  it('Codex app-server: its own tool, or a request for approval, discards the turn', async () => {
    for (const play of [
      ({ emit }: { emit: (m: string, p?: Record<string, unknown>) => void }) => emit('item/started', { item: { id: 'x', type: 'commandExecution', command: 'ls' } }),
      ({ request }: { request: (m: string, p?: unknown) => void }) => request('item/commandExecution/requestApproval', { itemId: 'x' })
    ]) {
      const f = await fixture()
      const codex = fakeCodexServer((t) => { play(t as never) })
      const accounts = new AccountClients(f.root, f.settings, async () => '', async () => 'codex', codex.serve)
      try {
        await expect(accounts.adapter('chatgpt').turn(req())).rejects.toThrow(/own tools/)
      } finally {
        accounts.close()
        await f.done()
      }
    }
  })

  it('Codex app-server: a failed turn says why, as a fixed message', async () => {
    const f = await fixture()
    const codex = fakeCodexServer(({ done }) => done('failed', 'You have hit your usage limit.\n\x1b[31mTry again later.\x1b[0m'))
    const accounts = new AccountClients(f.root, f.settings, async () => '', async () => 'codex', codex.serve)
    try {
      await expect(accounts.adapter('chatgpt').turn(req())).rejects.toThrow('Codex: your ChatGPT plan has reached its usage limit. Try again later.')
    } finally {
      accounts.close()
      await f.done()
    }
  })

  it('the answer stream holds back a possible tool fence and whitespace, and only adds what is new', () => {
    const out: string[] = []
    const a = new AnswerStream((t) => out.push(t))
    for (const d of ['  Hi', ' there', '\n`', '``net', 'aira-tool-calls\n[]', '\n```']) a.push(d)
    expect(out).toEqual(['Hi', ' there'])
    expect(a.rest('Hi there')).toBe('')
    const b = new AnswerStream(() => {})
    b.push('Use ```\nshow clock\n``` here')
    expect(b.shown).toBe('Use ```\nshow clock\n``` here')
  })
})

describe('API providers: effort, reported model, live thinking', () => {
  it('Anthropic sends the chosen effort (medium when none) and streams summarized thinking', async () => {
    const api = await fakeAnthropic({ answer: 'Idle.', thinking: 'The peer is not established. ' })
    try {
      const thinking: string[] = []
      let activity = 0
      const p = new AnthropicProvider('sk-ant-good-0000', 'claude-opus-5-5', { baseURL: api.url }, 'low')
      const r = await p.turn(req({ onThinking: (t) => thinking.push(t), onActivity: () => activity++ }))
      expect(thinking.join('')).toBe('The peer is not established. ')
      expect(r.model).toBe('claude-opus-5-5')
      expect(activity).toBeGreaterThan(3)
      await new AnthropicProvider('sk-ant-good-0000', 'claude-opus-5-5', { baseURL: api.url }).turn(req())
      const bodies = api.requests.filter((x) => x.method === 'POST').map((x) => x.body as { output_config: { effort: string }; thinking: { display: string } })
      expect(bodies.map((b) => b.output_config.effort)).toEqual(['low', 'medium'])
      expect(bodies[0]!.thinking.display).toBe('summarized')
    } finally {
      await api.close()
    }
  })

  it('OpenAI and Gemini send reasoning_effort only when one is chosen, and report the model', async () => {
    const bodies: Record<string, unknown>[] = []
    const send = vi.fn<typeof fetch>(async (_u, init) => {
      bodies.push(JSON.parse(String(init!.body)))
      return Response.json({ model: 'models/gemini-4-hydrogen-001', choices: [{ message: { content: 'Up.' }, finish_reason: 'stop' }] })
    })
    const r = await new ChatCompletionsProvider('gemini', 'k', 'gemini-4-hydrogen', send, 'high').turn(req())
    await new ChatCompletionsProvider('openai', 'k', 'gpt-5.4-mini', send).turn(req())
    expect(bodies[0]!['reasoning_effort']).toBe('high')
    expect('reasoning_effort' in bodies[1]!).toBe(false)
    expect(r.model).toBe('gemini-4-hydrogen-001')
  })

  it('Ollama sends think only to a model that can think, as a level for gpt-oss', async () => {
    expect(ollamaThink('qwen3:8b', true, 'low')).toBe(true)
    expect(ollamaThink('gpt-oss:20b', true, 'low')).toBe('low')
    expect(ollamaThink('library/gpt-oss:120b', true, 'high')).toBe('high')
    expect(ollamaThink('llama2:7b', false, 'high')).toBeUndefined()
    expect(ollamaThink('qwen3:8b', true, undefined)).toBeUndefined()
    const o = await fakeOllama({ models: ['qwen3:8b', 'llama3:8b'], noTools: [], thinkers: ['qwen3:8b'], script: [{ text: 'Up.', thinking: 'Checking the port. ' }, { text: 'Up.' }] })
    try {
      const thinking: string[] = []
      const r = await new OllamaProvider(o.url, 'qwen3:8b', { thinking: true }, 'medium').turn(req({ onThinking: (t) => thinking.push(t) }))
      expect(thinking.join('')).toBe('Checking the port. ')
      expect(r.model).toBe('qwen3:8b')
      // A model without the capability never gets `think` (Ollama would refuse the request).
      await new OllamaProvider(o.url, 'llama3:8b', { thinking: false }, 'medium').turn(req())
      const chats = o.requests.filter((x) => x.path === '/api/chat').map((x) => x.body as { think?: unknown })
      expect(chats.map((b) => b.think)).toEqual([true, undefined])
    } finally {
      await o.close()
    }
  })

  it('reasoning passes the same display filter as answers (placeholders shown as the user’s names)', async () => {
    const thinking: string[] = []
    const inner = {
      id: 'x',
      async turn(r: TurnRequest) {
        const token = r.system.match(/device-\d+-[a-f0-9]{6}/)?.[0] ?? ''
        r.onThinking(`Looking at ${token.slice(0, 4)}`)
        r.onThinking(`${token.slice(4)} now.`)
        return { message: { role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'ok' }] }, stop: 'end' as const }
      }
    }
    const privacy = new NetworkPrivacy()
    privacy.addSession({ name: 'core-sw1', host: '', tags: [] })
    await safeProvider(inner, { privacy }).turn(req({ system: 'Inspect core-sw1.', meta: { sessionName: 'core-sw1' }, onThinking: (t) => thinking.push(t) }))
    expect(thinking.join('')).toBe('Looking at core-sw1 now.')
  })
})

describe('agent loop: turn bracket and activity', () => {
  it('emits turn start/end with the selection and the reported model, and activity at most once a second', async () => {
    vi.useFakeTimers()
    try {
      const events: { type: string; [k: string]: unknown }[] = []
      const provider = {
        id: 'chatgpt',
        selection: { model: '', effort: 'low' as const },
        async turn(r: TurnRequest) {
          for (let i = 0; i < 5; i++) r.onActivity?.()
          vi.advanceTimersByTime(1500)
          r.onActivity?.()
          r.onText('Up.')
          return { message: { role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'Up.' }] }, stop: 'end' as const, model: 'gpt-6.2-sol' }
        }
      }
      const loop = new AgentLoop({ messages: [] }, { provider: async () => provider, system: () => 's', tools: { specs: [], call: async () => ({ text: '' }) }, emit: (e) => events.push(e as never) })
      await loop.run('q', { runId: 'r', signal: new AbortController().signal } as never)
      expect(events.filter((e) => e.type === 'turn')).toEqual([
        { type: 'turn', runId: 'r', state: 'start', provider: 'chatgpt', model: '', effort: 'low' },
        { type: 'turn', runId: 'r', state: 'end', provider: 'chatgpt', model: 'gpt-6.2-sol', effort: 'low', reported: true }
      ])
      expect(events.filter((e) => e.type === 'activity')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('panel status helpers', () => {
  it('summarizes the run with the model and effort', () => {
    expect(runSummary(10_800, 1, { model: 'gpt-6.2-sol', effort: 'medium' })).toBe('Answered in 10.8s · 1 step · gpt-6.2-sol · medium')
    expect(runSummary(4200, 0, { model: '' })).toBe('Answered in 4.2s · default model')
    expect(runSummary(6200, 3)).toBe('Answered in 6.2s · 3 steps')
  })

  it('reports silence after 45 s, in steps, and clears when the request ends', () => {
    vi.useFakeTimers()
    try {
      let last: number | null = Date.now()
      const seen: (number | null)[] = []
      const stop = watchSilence(() => last, (ms) => seen.push(ms))
      vi.advanceTimersByTime(44_000)
      expect(seen).toEqual([])
      vi.advanceTimersByTime(1_000)
      expect(seen).toEqual([SILENCE_MS])
      vi.advanceTimersByTime(14_000)
      expect(seen.at(-1)).toBe(SILENCE_MS)
      vi.advanceTimersByTime(1_000)
      expect(seen.at(-1)).toBe(60_000)
      // Anything from the provider resets it.
      last = Date.now()
      vi.advanceTimersByTime(1_000)
      expect(seen.at(-1)).toBeNull()
      last = null
      vi.advanceTimersByTime(120_000)
      expect(seen.at(-1)).toBeNull()
      stop()
      const n = seen.length
      vi.advanceTimersByTime(60_000)
      expect(seen).toHaveLength(n)
    } finally {
      vi.useRealTimers()
    }
    expect(silenceText('ChatGPT', 45_000)).toBe('No response from ChatGPT for 45s')
    expect(silenceText('ChatGPT', 125_000)).toBe('No response from ChatGPT for 2:00')
  })
})

describe('status line phases', () => {
  it('names the phase and restarts its timer when the phase changes', () => {
    const user = { kind: 'user', id: 'u', text: 'q' } as never
    expect(liveVerb([user])).toBe('Thinking')
    expect(liveVerb([user, { kind: 'step', id: 's', status: 'running', command: 'show version', cmdKind: 'read' } as never], 'core-sw1')).toBe('Reading show version on core-sw1')
    expect(liveVerb([user, { kind: 'assistant', id: 'a', text: 'Gi1' } as never])).toBe('Writing the answer')
    let c = nextPhase({ phase: '', at: 0, run: 0 }, 'Thinking', 1000, 1000)
    expect(c).toEqual({ phase: 'Thinking', at: 1000, run: 1000 })
    expect(nextPhase(c, 'Thinking', 1000, 8000)).toBe(c)
    c = nextPhase(c, 'Writing the answer', 1000, 8000)
    expect(c.at).toBe(8000)
    expect(nextPhase(c, 'Thinking', 9000, 9500)).toEqual({ phase: 'Thinking', at: 9000, run: 9000 })
  })
})

describe('opening URLs under WSL', () => {
  const env = (over: Partial<UrlEnv> = {}, files: string[] = []): UrlEnv => ({
    platform: 'linux', env: { PATH: '/usr/local/bin:/usr/bin:relative/bin' }, procVersion: 'Linux version 6.8.0-generic', executable: (p) => files.includes(p), ...over
  })
  const url = 'https://auth.openai.com/codex/device?a=1&b=2|x'

  it('detects WSL from /proc/version or the environment', () => {
    expect(isWsl(env())).toBe(false)
    expect(isWsl(env({ procVersion: 'Linux version 6.18.58.1-microsoft-standard-WSL2' }))).toBe(true)
    expect(isWsl(env({ env: { WSL_DISTRO_NAME: 'Ubuntu' } }))).toBe(true)
    expect(isWsl(env({ platform: 'darwin', env: { WSL_DISTRO_NAME: 'x' } }))).toBe(false)
  })

  it('prefers wslview, then explorer.exe (PATH or C:\\Windows), never cmd.exe; the URL is one argument', () => {
    const wsl = { env: { PATH: '/usr/bin:/mnt/c/WINDOWS', WSL_DISTRO_NAME: 'Ubuntu' } }
    expect(urlOpeners(url, env(wsl, ['/usr/bin/wslview', '/mnt/c/WINDOWS/explorer.exe']))).toEqual([['/usr/bin/wslview', [url]], ['/mnt/c/WINDOWS/explorer.exe', [url]]])
    expect(urlOpeners(url, env(wsl, ['/mnt/c/Windows/explorer.exe']))).toEqual([['/mnt/c/Windows/explorer.exe', [url]]])
    expect(urlOpeners(url, env(wsl, []))).toEqual([])
    expect(urlOpeners(url, env({}, ['/usr/bin/wslview']))).toEqual([])
    const all = urlOpeners(url, env(wsl, ['/usr/bin/wslview', '/mnt/c/WINDOWS/explorer.exe', '/mnt/c/WINDOWS/cmd.exe']))
    expect(all.some(([f]) => /cmd\.exe$/i.test(f))).toBe(false)
  })

  it('falls back to the next opener when one cannot start, then to Electron', async () => {
    const wsl = env({ env: { PATH: '/usr/bin', WSL_DISTRO_NAME: 'Ubuntu' } }, ['/usr/bin/wslview', '/mnt/c/Windows/explorer.exe'])
    const tried: string[] = []
    const fallback = vi.fn(async () => {})
    await openUrl(url, wsl, async (f) => { tried.push(f); return f.endsWith('explorer.exe') }, fallback)
    expect(tried).toEqual(['/usr/bin/wslview', '/mnt/c/Windows/explorer.exe'])
    expect(fallback).not.toHaveBeenCalled()
    await openUrl(url, wsl, async () => false, fallback)
    expect(fallback).toHaveBeenCalledWith(url)
    await openUrl(url, env(), async () => { throw new Error('not called') }, fallback)
    expect(fallback).toHaveBeenCalledTimes(2)
  })
})

describe('model list rules', () => {
  it('lists only Anthropic models the adapter can drive (adaptive thinking and effort)', () => {
    for (const id of ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5', 'claude-opus-4-6', 'claude-sonnet-4-8']) expect(anthropicDrivable(id), id).toBe(true)
    for (const m of ANTHROPIC_MODELS) expect(anthropicDrivable(m.id), m.id).toBe(true)
    for (const id of ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-5-20251101', 'claude-3-7-sonnet-latest', 'claude-sonnet-4-20250514', 'gpt-5']) expect(anthropicDrivable(id), id).toBe(false)
  })

  it('Local only: no model list is fetched for a cloud provider or an account', async () => {
    const apiKey = vi.fn(async () => 'sk-ant-good-0000')
    const s = { aiProvider: 'anthropic', aiModel: 'claude-opus-5-5', ollamaEndpoint: 'http://127.0.0.1:11434', ollamaModel: 'qwen3:8b', aiLocalOnly: true } as Settings
    const settings = { get: () => ({ ...s, aiConfigured: true }), apiKey } as unknown as SettingsService
    const accounts = { models: vi.fn(async () => []) } as unknown as AccountClients
    const ai = new AiService(settings, { accounts })
    for (const p of ['anthropic', 'openai', 'chatgpt'] as const) {
      const r = await ai.models(p)
      expect(r.source).toBe('curated')
      expect(r.note).toMatch(/^Local only:/)
    }
    expect(apiKey).not.toHaveBeenCalled()
    expect(accounts.models).not.toHaveBeenCalled()
  })

  it('a refused reasoning_effort names the Effort setting', async () => {
    const send = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'Unsupported parameter' } }, { status: 400 }))
    await expect(new ChatCompletionsProvider('openai', 'k', 'gpt-4o', send, 'high').turn(req())).rejects.toThrow(/choose Model default under Effort/)
    const plain = await new ChatCompletionsProvider('openai', 'k', 'gpt-4o', send).turn(req()).catch((e: Error) => e.message)
    expect(plain).toMatch(/HTTP 400/)
    expect(plain).not.toMatch(/Effort/)
  })
})

afterEach(() => vi.useRealTimers())
