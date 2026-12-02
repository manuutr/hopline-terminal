import { z } from 'zod'
import { CLOUD, isModelId, type Effort } from '@shared/providers'
import type { AiTestResult } from '@shared/types'
import { ChatCompletionsProvider } from './chat-completions'
import { CloudError, failure, httpError, namesSetting, providerEvent, readJson, readSse, settingRung } from './cloud-http'
import { fitContext } from './context'
import { parseArgs } from './ollama'
import { dataUrl } from './images'
import type { ChatMessage, LlmProvider, OnCheckSend, Part, TurnRequest, TurnResult } from './types'

const HOST = CLOUD.openai.host

/**
 * OpenAI models that reason (and so take `reasoning` and return summaries): the o-series and
 * GPT-5 onwards. GPT-4-era and chatgpt-4o models refuse the parameter. A model this rule gets
 * wrong is retried once without it (see turn()).
 */
export function openaiReasons(model: string): boolean {
  return !/^(gpt-4|gpt-3|chatgpt-4o|davinci|babbage)/i.test(model)
}

/** The conversation as Responses API input items (tool calls and results keep their call ids). */
function input(messages: ChatMessage[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const { role, parts } of messages) {
    const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')
    if (role === 'assistant') {
      if (text) out.push({ role: 'assistant', content: text })
      for (const p of parts) if (p.type === 'tool_call') out.push({ type: 'function_call', call_id: p.id, name: p.name, arguments: JSON.stringify(p.input) })
    } else {
      for (const p of parts) if (p.type === 'tool_result') out.push({ type: 'function_call_output', call_id: p.id, output: p.isError ? `ERROR: ${p.content}` : p.content })
      // Images: `input_image` parts with a data URL, before the question's `input_text`.
      const images = parts.flatMap((p) => (p.type === 'image' ? [{ type: 'input_image', image_url: dataUrl(p), detail: 'auto' }] : []))
      if (images.length) out.push({ role: 'user', content: [...images, ...(text ? [{ type: 'input_text', text }] : [])] })
      else if (text) out.push({ role: 'user', content: text })
    }
  }
  return out
}

const callItem = z.object({ type: z.literal('function_call'), call_id: z.string().min(1).max(256), name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), arguments: z.string().max(256 * 1024) })
const done = z.object({
  status: z.string().optional(),
  model: z.string().max(200).optional(),
  usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }).nullish(),
  incomplete_details: z.object({ reason: z.string().optional() }).nullish()
})

/**
 * OpenAI through the Responses API, streamed: reasoning summaries (`response.reasoning_summary_text.delta`)
 * go to the Thinking block and the answer (`response.output_text.delta`) to the panel as they are
 * written. Function calls are native (no text fence). `store: false`: nothing is kept on OpenAI's
 * side between turns. Chat Completions remains the fallback when /v1/responses is missing.
 */
export class OpenAIResponsesProvider implements LlmProvider {
  readonly id = 'openai'
  readonly logsWire = true
  readonly capabilities = { tools: true, maxContext: 64_000, vision: true }
  readonly selection: { model: string; effort?: Effort }
  private chat: ChatCompletionsProvider | null = null
  /** This endpoint has no /v1/responses: every later turn goes to Chat Completions. */
  private noResponses = false

  constructor(private readonly key: string, private readonly model: string, private readonly send: typeof fetch = fetch, private readonly effort?: Effort) {
    this.selection = { model, ...(effort ? { effort } : {}) }
  }

  private fallback(): ChatCompletionsProvider {
    return (this.chat ??= new ChatCompletionsProvider('openai', this.key, this.model, this.send, this.effort))
  }

  async health(): Promise<AiTestResult> {
    return this.fallback().health()
  }

  async listModels(): Promise<string[]> {
    return this.fallback().listModels()
  }

  /**
   * The reasoning settings to try, best first: a detailed summary with the effort, then the
   * default summary, then the summary without the effort, then none. A model whose HTTP 400 names
   * the reasoning setting is asked again with the next; the one that works is remembered per model.
   */
  async turn(req: TurnRequest): Promise<TurnResult> {
    if (this.noResponses) return this.fallback().turn(req)
    const effort: Record<string, string> = this.effort ? { effort: this.effort } : {}
    const all = openaiReasons(this.model)
      ? [{ summary: 'detailed', ...effort }, { summary: 'auto', ...effort }, ...(this.effort ? [{ summary: 'auto' }] : []), null]
      : [null]
    const key = `openai\0${this.model}\0${this.effort ?? ''}`
    let ladder = all.slice(Math.min(settingRung.get(key), all.length - 1))
    for (;;) {
      try {
        const r = await this.stream(req, 16_384, ladder[0] ?? null)
        // The setting that worked is remembered for this model, once it has worked.
        if (ladder.length < all.length) settingRung.set(key, all.length - ladder.length)
        return r
      } catch (e) {
        if (!(e instanceof CloudError)) throw e
        // No /v1/responses here: Chat Completions, for the rest of this provider's life.
        if (e.code === 'model_not_found' && (e as CloudError & { path?: string }).path === 'responses' && (await this.fallback().health()).ok) {
          this.noResponses = true
          return this.fallback().turn(req)
        }
        if (!e.setting || ladder.length < 2) {
          if (e.setting && this.effort) throw new CloudError('other', `${e.message} The model may not take an effort setting: choose Model default under Effort.`)
          throw e
        }
        ladder = ladder.slice(1)
      }
    }
  }

  private async stream(req: TurnRequest, outputLimit: number, reasoning: Record<string, string> | null): Promise<TurnResult> {
    const fitted = fitContext(req.system, req.messages, req.tools, this.capabilities.maxContext)
    const body = {
      model: this.model,
      instructions: req.system,
      input: input(fitted.messages),
      store: false,
      stream: true,
      max_output_tokens: outputLimit,
      ...(reasoning ? { reasoning } : {}),
      ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema, strict: false })) } : {})
    }
    await req.beforeSend?.(body)
    req.signal.throwIfAborted()
    req.onAttempt?.()
    const r = await this.send(`https://${HOST}/v1/responses`, {
      method: 'POST', headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      redirect: 'error', signal: req.signal, body: JSON.stringify(body)
    })
    if (!r.ok) {
      const data = await readJson(r)
      const err = httpError(r, data, HOST)
      if (r.status === 404) Object.assign(err, { path: 'responses' })
      if (r.status === 400 && reasoning && namesSetting(data, /\b(reasoning|effort|summary)\b/i)) err.setting = true
      throw err
    }
    const parts: Part[] = []
    // Filled by the stream callback (a holder, so the checks after it are not narrowed away).
    const st: { text: string; refusal: string; final: z.infer<typeof done> | null; failed: string | null } = { text: '', refusal: '', final: null, failed: null }
    const calls: Extract<Part, { type: 'tool_call' }>[] = []
    let lastSummary = ''
    await readSse(r, (data) => {
      const e = data as { type?: unknown; delta?: unknown; item_id?: unknown; summary_index?: unknown; item?: unknown; response?: unknown; message?: unknown }
      const type = typeof e.type === 'string' ? e.type : ''
      providerEvent('openai', type)
      req.onActivity?.()
      switch (type) {
        case 'response.reasoning_summary_text.delta': {
          if (typeof e.delta !== 'string') return
          // A new summary part starts its own paragraph.
          const key = `${String(e.item_id)}:${String(e.summary_index)}`
          if (lastSummary && key !== lastSummary) req.onThinking('\n\n')
          lastSummary = key
          req.onThinking(e.delta)
          return
        }
        case 'response.output_text.delta':
          if (typeof e.delta !== 'string') return
          st.text += e.delta
          req.onText(e.delta)
          return
        case 'response.refusal.delta':
          if (typeof e.delta === 'string') st.refusal += e.delta
          return
        case 'response.output_item.done': {
          const c = callItem.safeParse(e.item)
          if (c.success) {
            if (calls.some((x) => x.id === c.data.call_id)) throw new CloudError('other', 'The provider repeated a tool call ID.')
            calls.push({ type: 'tool_call', id: c.data.call_id, name: c.data.name, ...parseArgs(c.data.arguments) })
          }
          return
        }
        case 'response.completed':
        case 'response.incomplete':
          st.final = done.safeParse(e.response).data ?? {}
          return
        case 'response.failed':
          st.failed = 'The provider could not complete this request.'
          return
        case 'error':
          st.failed = 'The provider reported an error while answering.'
          return
      }
    }, req.signal)
    if (st.failed) throw new CloudError('other', st.failed)
    const f = st.final
    if (!f) throw new CloudError('other', 'The provider ended the answer early.')
    if (st.text) parts.push({ type: 'text', text: st.text })
    const reason = f.incomplete_details?.reason
    const refused = !!st.refusal || reason === 'content_filter'
    const truncated = f.status === 'incomplete' && reason === 'max_output_tokens'
    // A truncated or refused reply withholds its calls.
    const toolTurn = !refused && !truncated && calls.length > 0
    if (toolTurn) parts.push(...calls)
    const model = f.model && isModelId(f.model) ? f.model : undefined
    return {
      message: { role: 'assistant', parts },
      stop: refused ? 'refusal' : truncated ? 'max_tokens' : toolTurn ? 'tool_use' : 'end',
      ...(refused ? { detail: 'The provider declined this request.' } : {}),
      ...(model ? { model } : {}),
      ...(f.usage ? { usage: { inputTokens: f.usage.input_tokens, outputTokens: f.usage.output_tokens } } : {})
    }
  }

  async check(onSend: OnCheckSend): Promise<AiTestResult> {
    try {
      const result = await this.stream({
        system: 'Call connection_check once with an empty object.',
        messages: [{ role: 'user', parts: [{ type: 'text', text: 'Test the connection.' }] }],
        tools: [{ name: 'connection_check', description: 'Acknowledge the connection test.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }],
        signal: AbortSignal.timeout(30_000), onText: () => {}, onThinking: () => {},
        beforeSend: (body) => onSend({ method: 'POST', path: '/v1/responses', body })
      }, 1024, null)
      if (!result.message.parts.some((p) => p.type === 'tool_call' && !p.invalid && p.name === 'connection_check')) {
        return { ok: false, code: 'no_tools', message: 'This model did not complete the function-calling check. Choose a model that supports tools.' }
      }
      return { ok: true, code: 'ok', modelLabel: this.model, message: `Connected to ${this.model}` }
    } catch (e) {
      // An endpoint without /v1/responses: check Chat Completions instead.
      if (e instanceof CloudError && (e as CloudError & { path?: string }).path === 'responses') return this.fallback().check(onSend)
      return failure(e)
    }
  }
}
