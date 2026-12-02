import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CLOUD, isModelId, type Effort } from '@shared/providers'
import type { AiTestResult } from '@shared/types'
import { CloudError, failure, httpError, namesSetting, providerEvent, readJson, readSse, settingRung } from './cloud-http'
import { fitContext } from './context'
import type { ChatMessage, LlmProvider, OnCheckSend, Part, TurnRequest, TurnResult } from './types'

const HOST = CLOUD.gemini.host
/** Ids Netaira made up for a call Gemini sent without one: never sent back as Gemini's own. */
const LOCAL_ID = 'hop_'

/** The JSON-schema keys Gemini's function `parameters` (an OpenAPI subset) accepts. */
const SCHEMA_KEYS = new Set(['type', 'format', 'description', 'nullable', 'enum', 'maxItems', 'minItems', 'properties', 'required', 'minProperties', 'maxProperties', 'minLength', 'maxLength', 'pattern', 'anyOf', 'items', 'minimum', 'maximum', 'title', 'default'])

/** A tool's JSON schema in the subset Gemini takes (`additionalProperties`, `$schema` and the like dropped). */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(schema)) {
    if (!SCHEMA_KEYS.has(k)) continue
    if (k === 'type' && Array.isArray(v)) {
      const types = v.filter((t) => t !== 'null')
      out['type'] = types[0] ?? 'string'
      if (types.length < v.length) out['nullable'] = true
    } else if (k === 'properties' && v && typeof v === 'object') {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, geminiSchema(sub)]))
    } else if (k === 'items' || k === 'anyOf') out[k] = geminiSchema(v)
    else out[k] = v
  }
  return out
}

/**
 * The thinking settings for a model: thought summaries always; the effort as `thinkingLevel`
 * (Gemini 3 and later) or as a token budget (Gemini 2.x, where `thinkingBudget` is the control).
 */
export function geminiThinking(model: string, effort?: Effort): Record<string, unknown> {
  const legacy = /^gemini-(1|2)[.-]/.test(model)
  if (!effort) return { includeThoughts: true }
  return legacy ? { includeThoughts: true, thinkingBudget: { low: 1024, medium: 8192, high: 24576 }[effort] } : { includeThoughts: true, thinkingLevel: effort.toUpperCase() }
}

/** The conversation as Gemini contents: calls carry their thought signatures back; results name their call. */
function contents(messages: ChatMessage[]): Record<string, unknown>[] {
  const names = new Map<string, string>()
  const out: Record<string, unknown>[] = []
  for (const { role, parts } of messages) {
    const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
    if (role === 'assistant') {
      const list: Record<string, unknown>[] = text ? [{ text }] : []
      for (const p of parts) {
        if (p.type !== 'tool_call') continue
        names.set(p.id, p.name)
        list.push({
          functionCall: { name: p.name, args: p.input ?? {}, ...(p.id.startsWith(LOCAL_ID) ? {} : { id: p.id }) },
          ...(p.geminiThoughtSignature ? { thoughtSignature: p.geminiThoughtSignature } : {})
        })
      }
      if (list.length) out.push({ role: 'model', parts: list })
    } else {
      const list: Record<string, unknown>[] = []
      for (const p of parts) {
        if (p.type !== 'tool_result') continue
        list.push({ functionResponse: { name: names.get(p.id) ?? 'unknown', ...(p.id.startsWith(LOCAL_ID) ? {} : { id: p.id }), response: p.isError ? { error: p.content } : { result: p.content } } })
      }
      // Images as `inlineData` parts (the camelCase form of the API reference's Part), before the text.
      for (const p of parts) if (p.type === 'image') list.push({ inlineData: { mimeType: p.mediaType, data: p.data } })
      if (text) list.push({ text })
      if (list.length) out.push({ role: 'user', parts: list })
    }
  }
  return out
}

const partSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().max(64 * 1024).optional(),
  functionCall: z.object({ name: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/), args: z.record(z.string(), z.unknown()).nullish(), id: z.string().max(256).optional() }).optional()
}).passthrough()
const chunkSchema = z.object({
  candidates: z.array(z.object({ content: z.object({ parts: z.array(partSchema).max(256).optional() }).nullish(), finishReason: z.string().optional() })).max(8).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).nullish(),
  usageMetadata: z.object({ promptTokenCount: z.number().int().nonnegative().optional(), candidatesTokenCount: z.number().int().nonnegative().optional(), thoughtsTokenCount: z.number().int().nonnegative().optional() }).nullish(),
  modelVersion: z.string().max(200).optional()
})

/**
 * Gemini through its native API, streamed (`:streamGenerateContent?alt=sse`): parts marked
 * `thought: true` are the model's thought summaries and go to the Thinking block, other text to
 * the answer, as they arrive. The OpenAI-compatible endpoint is not used: it does not document
 * how thoughts stream. Function calls are native; their thought signatures go back with them, as
 * Gemini 3 and later require.
 */
export class GeminiProvider implements LlmProvider {
  readonly id = 'gemini'
  readonly logsWire = true
  readonly capabilities = { tools: true, maxContext: 64_000, vision: true }
  readonly selection: { model: string; effort?: Effort }

  constructor(private readonly key: string, private readonly model: string, private readonly send: typeof fetch = fetch, private readonly effort?: Effort) {
    this.selection = { model, ...(effort ? { effort } : {}) }
  }

  private url(path: string): string {
    return `https://${HOST}/v1beta/${path}`
  }

  private async get(path: string): Promise<unknown> {
    const r = await this.send(this.url(path), { method: 'GET', headers: { 'x-goog-api-key': this.key }, redirect: 'error', signal: AbortSignal.timeout(15_000) })
    const data = await readJson(r, 8 * 1024 * 1024)
    if (!r.ok) throw httpError(r, data, HOST)
    return data
  }

  async health(): Promise<AiTestResult> {
    try {
      if (!isModelId(this.model) || this.model.includes('/')) throw new CloudError('model_not_found', 'Enter a model ID.')
      const info = await this.get('models/' + encodeURIComponent(this.model))
      if (!z.object({ name: z.string().min(1) }).safeParse(info).success) throw new CloudError('other', 'The provider returned invalid model metadata.')
      return { ok: true, code: 'ok', message: `${this.model} is reachable` }
    } catch (e) { return failure(e) }
  }

  /** Gemini models that generate content (models.list, every page), embeddings, speech and images left out. */
  async listModels(): Promise<{ id: string; label: string }[]> {
    const out: { id: string; label: string }[] = []
    let token = ''
    for (let page = 0; page < 5; page++) {
      const parsed = z.object({
        models: z.array(z.object({ name: z.string().max(200), displayName: z.string().max(200).optional(), supportedGenerationMethods: z.array(z.string()).optional() })).max(1000).optional(),
        nextPageToken: z.string().max(2000).optional()
      }).safeParse(await this.get('models?pageSize=1000' + (token ? '&pageToken=' + encodeURIComponent(token) : '')))
      if (!parsed.success) break
      for (const m of parsed.data.models ?? []) {
        const id = m.name.replace(/^models\//, '')
        if (!/^gemini-/.test(id) || /(embedding|image|tts|live|aqa|audio)/.test(id)) continue
        if (!m.supportedGenerationMethods?.includes('generateContent')) continue
        out.push({ id, label: m.displayName || id })
      }
      token = parsed.data.nextPageToken ?? ''
      if (!token) break
    }
    return out
  }

  /**
   * The thinking settings to try, best first: thoughts with the effort, thoughts alone, none.
   * A model that refuses one (HTTP 400: a level it lacks, or no thinking at all) is asked again
   * with the next; the one that works is kept for later turns.
   */
  async turn(req: TurnRequest): Promise<TurnResult> {
    const all = this.effort ? [geminiThinking(this.model, this.effort), { includeThoughts: true }, null] : [{ includeThoughts: true }, null]
    const key = `gemini\0${this.model}\0${this.effort ?? ''}`
    let ladder = all.slice(Math.min(settingRung.get(key), all.length - 1))
    for (;;) {
      try {
        const r = await this.stream(req, 16_384, ladder[0] ?? null)
        // The setting that worked is remembered for this model, once it has worked.
        if (ladder.length < all.length) settingRung.set(key, all.length - ladder.length)
        return r
      } catch (e) {
        const refused = e instanceof CloudError && e.setting
        if (!refused || ladder.length < 2) {
          if (refused && this.effort) throw new CloudError('other', `${(e as Error).message} The model may not take an effort setting: choose Model default under Effort.`)
          throw e
        }
        ladder = ladder.slice(1)
      }
    }
  }

  private async stream(req: TurnRequest, outputLimit: number, thinking: Record<string, unknown> | null): Promise<TurnResult> {
    if (!isModelId(this.model) || this.model.includes('/')) throw new CloudError('model_not_found', 'Enter a model ID.')
    const fitted = fitContext(req.system, req.messages, req.tools, this.capabilities.maxContext)
    const body = {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: contents(fitted.messages),
      ...(req.tools.length ? { tools: [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.inputSchema) })) }] } : {}),
      generationConfig: { maxOutputTokens: outputLimit, ...(thinking ? { thinkingConfig: thinking } : {}) }
    }
    await req.beforeSend?.(body)
    req.signal.throwIfAborted()
    req.onAttempt?.()
    const r = await this.send(this.url(`models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`), {
      method: 'POST', headers: { 'x-goog-api-key': this.key, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      redirect: 'error', signal: req.signal, body: JSON.stringify(body)
    })
    if (!r.ok) {
      const data = await readJson(r)
      const err = httpError(r, data, HOST)
      if (r.status === 400 && thinking && namesSetting(data, /thinking[ _]?(config|level|budget)|include[ _]?thoughts/i)) err.setting = true
      throw err
    }
    const st: { text: string; finish: string; blocked: boolean; model?: string; usage?: TurnResult['usage']; calls: Extract<Part, { type: 'tool_call' }>[]; chunks: number } = { text: '', finish: '', blocked: false, calls: [], chunks: 0 }
    await readSse(r, (data) => {
      const c = chunkSchema.safeParse(data)
      st.chunks++
      req.onActivity?.()
      if (!c.success) return providerEvent('gemini', 'chunk:unreadable')
      const cand = c.data.candidates?.[0]
      const kinds = new Set<string>()
      for (const p of cand?.content?.parts ?? []) {
        if (p.functionCall) {
          kinds.add('functionCall')
          const id = p.functionCall.id || LOCAL_ID + randomUUID()
          if (st.calls.some((x) => x.id === id)) throw new CloudError('other', 'The provider repeated a tool call ID.')
          st.calls.push({ type: 'tool_call', id, name: p.functionCall.name, input: p.functionCall.args ?? {}, ...(p.thoughtSignature ? { geminiThoughtSignature: p.thoughtSignature } : {}) })
        } else if (typeof p.text === 'string' && p.text) {
          if (p.thought) {
            kinds.add('thought')
            req.onThinking(p.text)
          } else {
            kinds.add('text')
            st.text += p.text
            req.onText(p.text)
          }
        }
      }
      providerEvent('gemini', [...kinds].join('+') || (cand?.finishReason ? 'finish' : 'chunk'))
      if (cand?.finishReason) st.finish = cand.finishReason
      if (c.data.promptFeedback?.blockReason) st.blocked = true
      if (c.data.modelVersion && isModelId(c.data.modelVersion)) st.model = c.data.modelVersion
      const u = c.data.usageMetadata
      if (u?.promptTokenCount !== undefined) st.usage = { inputTokens: u.promptTokenCount, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) }
    }, req.signal)
    // A stream cut before its finishReason (a dropped connection) is incomplete: neither its calls
    // nor its text are acted on. A prompt blocked outright has no candidate to finish.
    if (!st.chunks || (!st.finish && !st.blocked)) throw new CloudError('other', 'The provider ended the answer early.')
    const refused = st.blocked || ['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'].includes(st.finish)
    const truncated = st.finish === 'MAX_TOKENS'
    if (st.finish === 'MALFORMED_FUNCTION_CALL') throw new CloudError('other', 'The model sent a malformed tool call. Ask again, or choose another model.')
    const toolTurn = !refused && !truncated && st.calls.length > 0
    const parts: Part[] = [...(st.text ? [{ type: 'text' as const, text: st.text }] : []), ...(toolTurn ? st.calls : [])]
    return {
      message: { role: 'assistant', parts },
      stop: refused ? 'refusal' : truncated ? 'max_tokens' : toolTurn ? 'tool_use' : st.finish === 'STOP' ? 'end' : 'other',
      ...(refused ? { detail: 'The provider declined this request.' } : {}),
      ...(st.model ? { model: st.model } : {}),
      ...(st.usage ? { usage: st.usage } : {})
    }
  }

  async check(onSend: OnCheckSend): Promise<AiTestResult> {
    try {
      const result = await this.stream({
        system: 'Call connection_check once with an empty object.',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Test the connection.' }] }],
        tools: [{ name: 'connection_check', description: 'Acknowledge the connection test.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
        signal: AbortSignal.timeout(30_000), onText: () => {}, onThinking: () => {},
        beforeSend: (body) => onSend({ method: 'POST', path: `/v1beta/models/${this.model}:streamGenerateContent`, body })
      }, 1024, null)
      if (!result.message.parts.some((p) => p.type === 'tool_call' && !p.invalid && p.name === 'connection_check')) {
        return { ok: false, code: 'no_tools', message: 'This model did not complete the function-calling check. Choose a model that supports tools.' }
      }
      return { ok: true, code: 'ok', modelLabel: this.model, message: `Connected to ${this.model}` }
    } catch (e) { return failure(e) }
  }
}
