import { createHash, randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { IMAGE_LIMITS, IMAGES_POLICY_OFF, imageTokens, type AgentImage } from '@shared/images'
import type { AgentEvent, Session, Settings } from '@shared/types'
import { Agent } from '../src/main/agent/agent'
import { AgentLoop, capImages, type Conversation, type ToolSet } from '../src/main/agent/loop'
import type { AuditLog } from '../src/main/db/audit'
import { openDb } from '../src/main/db'
import { EgressLog } from '../src/main/egress/store'
import { estimateTokens } from '../src/main/fleet/budget'
import type { TabControl } from '../src/main/host/client'
import * as S from '../src/main/ipc/schemas'
import { ChatCompletionsProvider } from '../src/main/llm/chat-completions'
import { estimate, fitContext } from '../src/main/llm/context'
import { egressProvider, scrubImages } from '../src/main/llm/egress'
import { GeminiProvider } from '../src/main/llm/gemini'
import { checkImage, checkImages, ImageRefused, sniffImage, type ImagePart } from '../src/main/llm/images'
import { OpenAIResponsesProvider } from '../src/main/llm/responses'
import { safeProvider } from '../src/main/llm/safe'
import { AiService } from '../src/main/llm/service'
import type { ChatMessage, LlmProvider, TurnRequest, TurnResult } from '../src/main/llm/types'
import { FAIL_CLOSED, parsePolicy } from '../src/main/policy/policy'
import type { SettingsService } from '../src/main/settings'
import { DataKey } from '../src/main/vault/datakey'
import { geminiStream, openaiStream } from './fake-cloud-sse'
import { fakeAnthropic, fakeOllama } from './fake-llm'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

/** A real PNG of random noise (so it can't compress below a few KB), `w`×`h`. */
function png(w = 64, h = 48): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), randomBytes(w * 3)])))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}

/** The header of a baseline JPEG (APP0, then SOF0 with the size): what main reads. */
function jpeg(w: number, h: number): Buffer {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00])
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])])
}

const gif = (w: number, h: number) => Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([w & 0xff, w >> 8, h & 0xff, h >> 8]), Buffer.alloc(8)])

function webpX(w: number, h: number): Buffer {
  const b = Buffer.alloc(30)
  b.write('RIFF', 0, 'latin1')
  b.writeUInt32LE(22, 4)
  b.write('WEBP', 8, 'latin1')
  b.write('VP8X', 12, 'latin1')
  b.writeUIntLE(w - 1, 24, 3)
  b.writeUIntLE(h - 1, 27, 3)
  return b
}

const PNG = png()
const B64 = PNG.toString('base64')
const img = (over: Partial<AgentImage> = {}): AgentImage => ({ mediaType: 'image/png', data: B64, ...over })
const part = (): ImagePart => checkImage(img())
const noop = () => {}
const turnReq = (messages: ChatMessage[], over: Partial<TurnRequest> = {}): TurnRequest => ({
  system: 'You are Netaira.', messages, tools: [], signal: new AbortController().signal, onText: noop, onThinking: noop, meta: { runId: 'r1', source: 'agent', sessionName: 'core-sw1' }, ...over
})
const withImage = (text: string): ChatMessage[] => [{ role: 'user', parts: [part(), { type: 'text', text }] }]
const unlocked = () => {
  const k = new DataKey()
  k.setKey(randomBytes(32))
  return k
}
function fakeSettings(p: Partial<Settings>): SettingsService {
  const s = { aiProvider: 'anthropic', aiModel: 'claude-opus-5-5', ollamaEndpoint: 'http://127.0.0.1:11434', ollamaModel: 'qwen3:8b', egressLog: true, ...p } as Settings
  return { get: () => ({ ...s, aiConfigured: true }), apiKey: async () => 'sk-ant-api03-IMAGES-TEST' } as unknown as SettingsService
}
/** Every logged payload, decrypted, as one string. */
async function logged(log: EgressLog): Promise<string> {
  return (await Promise.all(log.list().map(async (r) => (await log.get(r.id))!.payload ?? ''))).join('\n')
}
const noBase64 = (text: string) => {
  expect(text).not.toContain(B64.slice(0, 200))
  expect(text).not.toContain(B64.slice(-200))
  expect(text).not.toMatch(/iVBORw0KGgo[A-Za-z0-9+/]{100}/)
}

describe('checking an image in main', () => {
  it('reads the type and size from the bytes, and its SHA-256', () => {
    expect(checkImage(img())).toMatchObject({ type: 'image', mediaType: 'image/png', width: 64, height: 48, sha256: createHash('sha256').update(PNG).digest('hex') })
    expect(sniffImage(jpeg(800, 600))).toEqual({ mediaType: 'image/jpeg', width: 800, height: 600 })
    expect(sniffImage(gif(320, 200))).toEqual({ mediaType: 'image/gif', width: 320, height: 200 })
    expect(sniffImage(webpX(1000, 700))).toEqual({ mediaType: 'image/webp', width: 1000, height: 700 })
    expect(sniffImage(Buffer.from('%PDF-1.7 not an image'))).toBeNull()
  })

  it('refuses mismatched magic bytes, bad base64, too large, too many pixels and too many images', () => {
    expect(() => checkImage(img({ mediaType: 'image/jpeg' }))).toThrow(/says it is image\/jpeg, but its bytes are image\/png/)
    expect(() => checkImage(img({ data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64') }))).toThrow(/not a PNG, JPEG, WebP or GIF/)
    expect(() => checkImage(img({ data: B64.slice(1) }))).toThrow(ImageRefused)
    expect(() => checkImage(img({ data: 'data:image/png;base64,' + B64 }))).toThrow(/base64/)
    expect(() => checkImage(img({ data: 'A'.repeat(4 * 1024 * 1024) }))).toThrow(/larger than 2 MB/)
    expect(() => checkImage(img({ mediaType: 'image/jpeg', data: jpeg(4000, 3000).toString('base64') }))).toThrow(/4000x3000 px; at most 1568/)
    expect(() => checkImages(Array.from({ length: IMAGE_LIMITS.perMessage + 1 }, () => img()))).toThrow(/At most 4 images/)
    expect(checkImages(undefined)).toEqual([])
  })
})

describe('the agent:run request', () => {
  const ok = { tabId: 't1', prompt: 'what is wrong in this topology?' }
  it('takes up to four images as {mediaType, data}', () => {
    expect(S.AgentRequest.parse({ ...ok, images: [img()] }).images).toHaveLength(1)
  })
  it('refuses too many, too large, a bad type, a data: URL, extra keys and an empty list', () => {
    const bad = [
      { ...ok, images: Array.from({ length: 5 }, () => img()) },
      { ...ok, images: [img({ data: 'A'.repeat(3_000_000) })] },
      { ...ok, images: [{ mediaType: 'image/svg+xml', data: B64 }] },
      { ...ok, images: [img({ data: 'data:image/png;base64,' + B64 })] },
      { ...ok, images: [{ ...img(), width: 64 }] },
      { ...ok, images: [] }
    ]
    for (const b of bad) expect(S.AgentRequest.safeParse(b).success).toBe(false)
  })
})

describe('token estimates count images by size, never by base64 length', () => {
  it('uses ceil(w/28)×ceil(h/28), capped', () => {
    expect(imageTokens(1568, 1568)).toBe(3136)
    expect(imageTokens(64, 48)).toBe(3 * 2)
    expect(imageTokens(100_000, 100_000)).toBe(4784)
  })
  it('budget and context fitting add the fixed estimate', () => {
    const p = part()
    const base = estimateTokens({ system: '', tools: [], messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }] })
    expect(estimateTokens({ system: '', tools: [], messages: [{ role: 'user', parts: [p, { type: 'text', text: 'hi' }] }] })).toBe(base + imageTokens(p.width, p.height))
    const fitted = fitContext('sys', [{ role: 'user', parts: [p, { type: 'text', text: 'hi' }] }], [], 32_000)
    expect(fitted.tokens).toBeLessThan(estimate(p.data) / 10)
    expect(fitted.messages[0]!.parts[0]).toBe(p)
  })
})

describe('safeProvider and images', () => {
  it('passes image bytes through unchanged and still redacts the text', async () => {
    let seen: TurnRequest | undefined
    const inner: LlmProvider = { id: 'x', capabilities: { tools: true, maxContext: 32_000, vision: true }, turn: async (r) => ((seen = r), { message: { role: 'assistant', parts: [] }, stop: 'end' }) }
    const p = part()
    await safeProvider(inner).turn(turnReq([{ role: 'user', parts: [p, { type: 'text', text: 'enable secret 5 $1$abcd$SECRETHASHVALUE1234' }] }]))
    const parts = seen!.messages[0]!.parts
    expect(parts[0]).toBe(p)
    expect(parts[1]).toMatchObject({ type: 'text' })
    expect(JSON.stringify(parts[1])).not.toContain('SECRETHASHVALUE1234')
  })
})

describe('wire shapes', () => {
  it('Anthropic: an image block (base64 source) before the text; the egress log has a placeholder, no base64', async () => {
    const api = await fakeAnthropic({ answer: 'A spine-leaf fabric.' })
    const log = new EgressLog(openDb(':memory:'), unlocked())
    try {
      const ai = new AiService(fakeSettings({}), { anthropicBaseURL: api.url, egress: log })
      const p = await ai.provider()
      expect(p.capabilities?.vision).toBe(true)
      await safeProvider(p).turn(turnReq([{ role: 'user', parts: [{ type: 'tool_result', id: 'toolu_1', content: 'ok' }, { type: 'text', text: 'what is this?' }, part()] }]))
      const sent = api.requests.find((r) => r.path.startsWith('/v1/messages'))!.body as { messages: { content: { type: string }[] }[] }
      expect(sent.messages[0]!.content.map((b) => b.type)).toEqual(['tool_result', 'image', 'text'])
      expect(sent.messages[0]!.content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: B64 } })
      const payload = await logged(log)
      noBase64(payload)
      expect(JSON.parse(payload).messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: { image: { mediaType: 'image/png', width: 64, height: 48, bytes: PNG.length, sha256: createHash('sha256').update(PNG).digest('hex') } } } })
      // The row keeps the size that went on the wire, not the placeholder's.
      expect(log.list()[0]!.bytes).toBeGreaterThan(B64.length)
    } finally {
      await api.close()
    }
  })

  it('Ollama: the message `images` field, raw base64; vision only when /api/show lists it', async () => {
    const o = await fakeOllama({ models: ['llava:7b', 'qwen3:8b'], vision: ['llava:7b'], script: [{ text: 'a rack' }] })
    const log = new EgressLog(openDb(':memory:'), unlocked())
    try {
      expect((await new AiService(fakeSettings({ aiProvider: 'ollama', ollamaEndpoint: o.url, ollamaModel: 'qwen3:8b' })).provider()).capabilities?.vision).toBe(false)
      const models = await new AiService(fakeSettings({})).ollamaModels(o.url)
      expect(models.ok && models.models.find((m) => m.name === 'llava:7b')?.vision).toBe(true)
      const ai = new AiService(fakeSettings({ aiProvider: 'ollama', ollamaEndpoint: o.url, ollamaModel: 'llava:7b' }), { egress: log })
      expect(await ai.health()).toMatchObject({ ok: true, vision: true })
      const p = await ai.provider()
      expect(p.capabilities?.vision).toBe(true)
      await safeProvider(p).turn(turnReq(withImage('what is in the rack?')))
      const chat = o.requests.find((r) => r.path === '/api/chat')!.body as { messages: { role: string; content: string; images?: string[] }[] }
      expect(chat.messages.at(-1)).toEqual({ role: 'user', content: 'what is in the rack?', images: [B64] })
      noBase64(await logged(log))
    } finally {
      await o.close()
    }
  })

  it('OpenAI Responses: input_image with a data URL, then input_text', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(openaiStream({ text: ['ok'] }))
    const log = new EgressLog(openDb(':memory:'), unlocked())
    const p = egressProvider(new OpenAIResponsesProvider('k', 'gpt-5.4-mini', send), { log, required: true, target: { provider: 'openai', model: 'gpt-5.4-mini', destination: 'api.openai.com' } })
    expect(p.capabilities?.vision).toBe(true)
    await safeProvider(p).turn(turnReq(withImage('read the error dialog')))
    const body = JSON.parse(String(send.mock.calls[0]![1]!.body)) as { input: unknown[] }
    expect(body.input.at(-1)).toEqual({ role: 'user', content: [{ type: 'input_image', image_url: `data:image/png;base64,${B64}`, detail: 'auto' }, { type: 'input_text', text: 'read the error dialog' }] })
    noBase64(await logged(log))
  })

  it('OpenAI Chat Completions: image_url parts with a data URL; only the openai vendor has vision', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }))
    const cc = new ChatCompletionsProvider('openai', 'k', 'gpt-5.4-mini', send)
    expect(cc.capabilities.vision).toBe(true)
    expect(new ChatCompletionsProvider('gemini', 'k', 'gemini-x', send).capabilities.vision).toBe(false)
    await safeProvider(cc).turn(turnReq(withImage('graph?')))
    const body = JSON.parse(String(send.mock.calls[0]![1]!.body)) as { messages: unknown[] }
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${B64}`, detail: 'auto' } }, { type: 'text', text: 'graph?' }] })
  })

  it('Gemini: an inlineData part before the text', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(geminiStream({ text: ['ok'] }))
    const log = new EgressLog(openDb(':memory:'), unlocked())
    const p = egressProvider(new GeminiProvider('k', 'gemini-4-hydrogen', send), { log, required: true, target: { provider: 'gemini', model: 'gemini-4-hydrogen', destination: 'generativelanguage.googleapis.com' } })
    await safeProvider(p).turn(turnReq(withImage('topology?')))
    const body = JSON.parse(String(send.mock.calls[0]![1]!.body)) as { contents: unknown[] }
    expect(body.contents.at(-1)).toEqual({ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: B64 } }, { text: 'topology?' }] })
    noBase64(await logged(log))
  })
})

describe('the egress log never stores image bytes', () => {
  it('replaces known images, data URLs, and any other long base64 image as a backstop', () => {
    const p = part()
    const stray = png(40, 40).toString('base64')
    const { body, replaced } = scrubImages({ a: p.data, b: [`data:image/png;base64,${p.data}`], c: { d: stray }, e: 'short text' }, [{ role: 'user', parts: [p] }])
    expect(replaced).toBe(3)
    const text = JSON.stringify(body)
    noBase64(text)
    expect(text).not.toContain(stray.slice(0, 100))
    expect(body).toMatchObject({ c: { d: { image: { mediaType: 'image/png', width: 40, height: 40 } } }, e: 'short text' })
  })
  it('a body without images is logged as the same object', () => {
    const b = { messages: [{ role: 'user', content: 'x'.repeat(5000) }] }
    expect(scrubImages(b, []).body).toBe(b)
  })
})

/** A provider that records every request and answers with text. */
function recorder(vision: boolean, model = 'test-model') {
  const seen: TurnRequest[] = []
  const provider: LlmProvider = {
    id: 'ollama', selection: { model }, capabilities: { tools: true, maxContext: 32_000, vision },
    turn: async (r): Promise<TurnResult> => (seen.push({ ...r, messages: structuredClone(r.messages) }), { message: { role: 'assistant', parts: [{ type: 'text', text: 'seen' }] }, stop: 'end' })
  }
  return { provider, seen }
}
const tools: ToolSet = { specs: [], call: async () => ({ text: '' }) }

describe('the agent loop and images', () => {
  it('a model without vision: refused before anything is sent; the question leaves no trace in history', async () => {
    const r = recorder(false, 'qwen3:8b')
    const conv: Conversation = { messages: [] }
    const loop = new AgentLoop(conv, { provider: async () => r.provider, system: () => 's', tools, emit: noop })
    const done = await loop.run({ text: 'what is this?', images: [part()] }, { runId: 'r', signal: new AbortController().signal })
    expect(done.error).toBe("qwen3:8b can't read images. Pick a model that can, or remove the image.")
    expect(r.seen).toEqual([])
    expect(conv.messages).toEqual([])
  })

  it('images go before the text; a failed run removes the images with the question', async () => {
    const r = recorder(true)
    const conv: Conversation = { messages: [] }
    let fail = false
    const provider: LlmProvider = { ...r.provider, turn: async (q) => (fail ? Promise.reject(new Error('boom')) : r.provider.turn(q)) }
    const loop = new AgentLoop(conv, { provider: async () => provider, system: () => 's', tools, emit: noop })
    await loop.run({ text: 'first', images: [part(), part()] }, { runId: 'r1', signal: new AbortController().signal })
    expect(r.seen[0]!.messages[0]!.parts.map((p) => p.type)).toEqual(['image', 'image', 'text'])
    fail = true
    expect((await loop.run({ text: 'second', images: [part()] }, { runId: 'r2', signal: new AbortController().signal })).error).toBe('boom')
    expect(conv.messages.map((m) => m.parts.map((p) => p.type))).toEqual([['image', 'image', 'text'], ['text']])
  })

  it('history with images and a model switched to one without vision: refused, never dropped silently', async () => {
    const conv: Conversation = { messages: [] }
    await new AgentLoop(conv, { provider: async () => recorder(true).provider, system: () => 's', tools, emit: noop }).run({ text: 'look', images: [part()] }, { runId: 'a', signal: new AbortController().signal })
    const blind = recorder(false, 'gpt-6-luna')
    const done = await new AgentLoop(conv, { provider: async () => blind.provider, system: () => 's', tools, emit: noop }).run('and now?', { runId: 'b', signal: new AbortController().signal })
    expect(done.error).toMatch(/This conversation has images, and gpt-6-luna can't read them/)
    expect(blind.seen).toEqual([])
    expect(conv.messages).toHaveLength(2)
  })

  it(`keeps the last ${IMAGE_LIMITS.history} images; older ones become a placeholder and later signed reasoning is dropped`, () => {
    const conv: Conversation = { messages: [] }
    for (let i = 0; i < 5; i++) {
      conv.messages.push({ role: 'user', parts: [part(), part(), { type: 'text', text: `q${i}` }] })
      conv.messages.push({ role: 'assistant', parts: [{ type: 'text', text: `a${i}` }], native: { provider: 'anthropic', content: [{ type: 'thinking', thinking: 't', signature: 's' }] } })
    }
    expect(capImages(conv)).toBe(2)
    expect(conv.messages[0]!.parts).toEqual([{ type: 'text', text: '[image removed from history: 64x48]' }, { type: 'text', text: '[image removed from history: 64x48]' }, { type: 'text', text: 'q0' }])
    expect(conv.messages.flatMap((m) => m.parts).filter((p) => p.type === 'image')).toHaveLength(8)
    expect(conv.messages.filter((m) => m.native)).toEqual([])
    expect(capImages(conv)).toBe(0)
  })
})

describe('a real Ollama model without vision', () => {
  it('is refused before /api/chat is called', async () => {
    const o = await fakeOllama({ models: ['qwen3:8b'], script: [{ text: 'never' }] })
    try {
      const ai = new AiService(fakeSettings({ aiProvider: 'ollama', ollamaEndpoint: o.url, ollamaModel: 'qwen3:8b' }))
      const conv: Conversation = { messages: [] }
      const done = await new AgentLoop(conv, { provider: () => ai.provider(), system: () => 's', tools, emit: noop }).run({ text: 'rack?', images: [part()] }, { runId: 'o', signal: new AbortController().signal })
      expect(done.error).toBe("qwen3:8b can't read images. Pick a model that can, or remove the image.")
      expect(o.requests.filter((r) => r.path === '/api/chat')).toEqual([])
    } finally {
      await o.close()
    }
  })
})

describe('the team policy lock', () => {
  it('`assistantImages: false` sets the lock; an invalid policy fails closed with it on', () => {
    const on = parsePolicy(JSON.stringify({ version: 1, assistantImages: false }), '/p.json')
    expect(on.state === 'active' && on.locks.assistantImagesDisabled).toBe(true)
    const off = parsePolicy(JSON.stringify({ version: 1, assistantImages: true }), '/p.json')
    expect(off.locks.assistantImagesDisabled).toBe(false)
    expect(parsePolicy(JSON.stringify({ version: 1 }), '/p.json').locks.assistantImagesDisabled).toBe(false)
    expect(FAIL_CLOSED.assistantImagesDisabled).toBe(true)
    expect(parsePolicy(JSON.stringify({ version: 1, assistantImages: 'no' }), '/p.json').state).toBe('invalid')
  })

  it('the agent refuses a question with images under the lock, before any run; bad bytes too', async () => {
    const session = { id: 's1', name: 'dev', host: '10.0.0.1', platform: 'iosxe' } as unknown as Session
    const term = { get: (id: string) => (id === 't1' ? { tabId: 't1', session } : undefined) } as unknown as TabControl
    const settings = { get: () => ({ aiReadOnly: true, commandTimeoutMs: 5000, outputCapBytes: 512 * 1024, aiRunTokenBudget: 100_000 }) } as unknown as SettingsService
    let locked = true
    const r = recorder(true)
    const events: AgentEvent[] = []
    let finished: (e: AgentEvent) => void = noop
    const agent = new Agent({ term, settings, audit: {} as AuditLog, provider: async () => r.provider, emit: (e) => (events.push(e), e.type === 'done' && finished(e)), locks: () => ({ assistantImagesDisabled: locked }) })
    expect(() => agent.start({ tabId: 't1', prompt: 'look', images: [img()] })).toThrow(IMAGES_POLICY_OFF)
    // Text alone is not affected.
    const doneText = new Promise<AgentEvent>((res) => (finished = res))
    agent.start({ tabId: 't1', prompt: 'just text' })
    await doneText
    locked = false
    expect(() => agent.start({ tabId: 't1', prompt: 'look', images: [img({ mediaType: 'image/webp' })] })).toThrow(/bytes are image\/png/)
    const done = new Promise<AgentEvent>((res) => (finished = res))
    agent.start({ tabId: 't1', prompt: 'look', images: [img()] })
    expect(await done).toMatchObject({ type: 'done' })
    expect(r.seen.at(-1)!.messages.at(-1)!.parts.map((p) => p.type)).toEqual(['image', 'text'])
  })
})
