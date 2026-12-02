import { z } from 'zod'
import { CLOUD, isModelId, type Effort } from '@shared/providers'
import type { AiTestResult } from '@shared/types'
import { CloudError, failure, httpError, readJson } from './cloud-http'
import type { ChatMessage, LlmProvider, OnCheckSend, Part, TurnRequest, TurnResult } from './types'
import { fitContext } from './context'
import { parseArgs } from './ollama'
import { dataUrl } from './images'

type Vendor = 'openai' | 'gemini'
const paths = { openai: '/v1', gemini: '/v1beta/openai' }
const callSchema = z.object({
  type: z.literal('function'),
  id: z.string().min(1).max(256 * 1024),
  function: z.object({ name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), arguments: z.string().max(256 * 1024) }),
  extra_content: z.object({ google: z.object({ thought_signature: z.string().optional() }).optional() }).optional()
})
const replySchema = z.object({
  choices: z.array(z.object({
    finish_reason: z.string(),
    message: z.object({
      content: z.string().nullish(),
      refusal: z.string().nullish(),
      tool_calls: z.array(callSchema).max(32).nullish()
    })
  })).min(1),
  usage: z.object({ prompt_tokens: z.number().int().nonnegative(), completion_tokens: z.number().int().nonnegative() }).optional(),
  model: z.string().max(200).optional()
})

function history(messages: ChatMessage[], vendor: Vendor) {
  const result: Record<string, unknown>[] = []
  for (const { role, parts } of messages) {
    const content = parts.filter(p => p.type === 'text').map(p => p.text).join('\n')
    if (role === 'assistant') {
      const calls = parts.filter(p => p.type === 'tool_call').map(p => ({
        id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input) },
        ...(vendor === 'gemini' && p.geminiThoughtSignature ? { extra_content: { google: { thought_signature: p.geminiThoughtSignature } } } : {})
      }))
      result.push({ role, content: content || null, ...(calls.length ? { tool_calls: calls } : {}) })
    } else {
      for (const p of parts) if (p.type === 'tool_result') result.push({ role: 'tool', tool_call_id: p.id, content: p.isError ? `ERROR: ${p.content}` : p.content })
      // Images: `image_url` content parts with a data URL, before the text part.
      const images = parts.flatMap((p) => (p.type === 'image' ? [{ type: 'image_url', image_url: { url: dataUrl(p), detail: 'auto' } }] : []))
      if (images.length) result.push({ role, content: [...images, ...(content ? [{ type: 'text', text: content }] : [])] })
      else if (content) result.push({ role, content })
    }
  }
  return result
}

export class ChatCompletionsProvider implements LlmProvider {
  readonly logsWire = true
  readonly capabilities: { tools: boolean; maxContext: number; vision: boolean }
  readonly selection: { model: string; effort?: Effort }
  /**
   * `effort`: sent as `reasoning_effort` (OpenAI reasoning models; Gemini's OpenAI-compatible
   * endpoint maps it to its thinking level). Only when chosen: a model without reasoning refuses
   * the field, and the connection check never sends it.
   */
  constructor(readonly id: Vendor, private readonly key: string, private readonly model: string, private readonly send: typeof fetch = fetch, private readonly effort?: Effort) {
    this.selection = { model, ...(effort ? { effort } : {}) }
    // Images only to OpenAI itself (the fixed host): its Chat Completions takes `image_url` parts.
    // The Gemini vendor here is unused by the app (Gemini runs on its native API, gemini.ts).
    this.capabilities = { tools: true, maxContext: 64_000, vision: id === 'openai' }
  }

  private async request(path: string, signal: AbortSignal, body?: unknown): Promise<unknown> {
    const host = CLOUD[this.id].host
    const r = await this.send(`https://${host}${paths[this.id]}${path}`, {
      method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${this.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      redirect: 'error', signal, ...(body ? { body: JSON.stringify(body) } : {})
    })
    const data = await readJson(r)
    if (r.ok) return data
    // Error messages can echo credentials, request bodies or device output. Only expose fixed messages.
    throw httpError(r, data, host)
  }

  async health(): Promise<AiTestResult> {
    try {
      // The model occupies exactly one path segment.
      if (!this.model || this.model === '.' || this.model === '..') throw new CloudError('model_not_found', 'Enter a model ID.')
      const info = await this.request('/models/' + encodeURIComponent(this.model), AbortSignal.timeout(15_000))
      if (!z.object({ id: z.string().min(1) }).safeParse(info).success) throw new CloudError('other', 'The provider returned invalid model metadata.')
      return { ok: true, code: 'ok', message: `${this.model} is reachable` }
    } catch (e) { return failure(e) }
  }

  /**
   * Chat model ids from GET /models (no prompt, nothing logged). OpenAI lists every model the key
   * can use, embeddings and audio included: only chat families are kept. Gemini's ids come as
   * "models/…".
   */
  async listModels(): Promise<string[]> {
    const parsed = z.object({ data: z.array(z.object({ id: z.string().max(200) })).max(2000) }).safeParse(await this.request('/models', AbortSignal.timeout(15_000)))
    if (!parsed.success) return []
    const ids = parsed.data.data.map((m) => m.id.replace(/^models\//, ''))
    const chat = this.id === 'openai'
      ? ids.filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id) && !/(audio|realtime|tts|transcribe|image|embedding|search|instruct)/.test(id))
      : ids.filter((id) => /^gemini-/.test(id) && !/(embedding|image|tts|live|aqa)/.test(id))
    return [...new Set(chat)].sort().reverse()
  }

  async turn(req: TurnRequest): Promise<TurnResult> {
    return this.complete(req, 8192, this.effort)
  }

  private async complete(req: TurnRequest, outputLimit: number, effort?: Effort): Promise<TurnResult> {
    const fitted = fitContext(req.system, req.messages, req.tools, this.capabilities.maxContext)
    const body = {
      model: this.model,
      messages: [{ role: 'system', content: req.system }, ...history(fitted.messages, this.id)],
      ...(this.id === 'openai' ? { store: false, max_completion_tokens: outputLimit } : { max_tokens: outputLimit }),
      ...(effort ? { reasoning_effort: effort } : {}),
      ...(req.tools.length ? { tools: req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {})
    }
    await req.beforeSend?.(body)
    req.signal.throwIfAborted()
    req.onAttempt?.()
    let raw: unknown
    try {
      raw = await this.request('/chat/completions', req.signal, body)
    } catch (e) {
      // A model without reasoning refuses `reasoning_effort` (HTTP 400): say which setting to change.
      if (effort && e instanceof CloudError && e.code === 'other') throw new CloudError('other', `${e.message} The model may not take an effort setting: choose Model default under Effort.`)
      throw e
    }
    const parsed = replySchema.safeParse(raw)
    if (!parsed.success) throw new CloudError('other', 'The provider returned an unreadable response.')
    const { choices, usage, model } = parsed.data
    const { message, finish_reason: finish } = choices[0]!
    const parts: Part[] = []
    if (message.content) {
      parts.push({ type: 'text', text: message.content })
      req.onText(message.content)
    }
    const refused = !!message.refusal || finish === 'content_filter'
    // Gemini's OpenAI-compatible endpoint reports "stop" on replies that carry tool calls.
    // A truncated ("length") or filtered reply still withholds its calls.
    const toolTurn = finish === 'tool_calls' || (finish === 'stop' && !!message.tool_calls?.length)
    if (!refused && toolTurn) {
      const ids = new Set<string>()
      for (const call of message.tool_calls ?? []) {
        if (ids.has(call.id)) throw new CloudError('other', 'The provider repeated a tool call ID.')
        ids.add(call.id)
        parts.push({
          type: 'tool_call', id: call.id, name: call.function.name, ...parseArgs(call.function.arguments),
          ...(this.id === 'gemini' ? { geminiThoughtSignature: call.extra_content?.google?.thought_signature } : {})
        })
      }
      if (!ids.size) throw new CloudError('other', 'The model finished a tool turn without a tool call.')
    }
    return {
      message: { role: 'assistant', parts },
      stop: refused ? 'refusal' : finish === 'length' ? 'max_tokens' : toolTurn ? 'tool_use' : finish === 'stop' ? 'end' : 'other',
      ...(refused ? { detail: 'The provider declined this request.' } : {}),
      ...(model && isModelId(model.replace(/^models\//, '')) ? { model: model.replace(/^models\//, '') } : {}),
      ...(usage ? { usage: { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } } : {})
    }
  }

  async check(onSend: OnCheckSend): Promise<AiTestResult> {
    try {
      const result = await this.complete({
        system: 'Call connection_check once with an empty object.',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Test the connection.' }] }],
        tools: [{ name: 'connection_check', description: 'Acknowledge the connection test.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
        signal: AbortSignal.timeout(30_000), onText: () => {}, onThinking: () => {},
        beforeSend: body => onSend({ method: 'POST', path: paths[this.id] + '/chat/completions', body })
      }, 512)
      if (!result.message.parts.some(p => p.type === 'tool_call' && !p.invalid && p.name === 'connection_check')) {
        return { ok: false, code: 'no_tools', message: 'This model did not complete the function-calling check. Choose a model that supports tools.' }
      }
      return { ok: true, code: 'ok', modelLabel: this.model, message: `Connected to ${this.model}` }
    } catch (e) { return failure(e) }
  }
}
