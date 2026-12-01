/**
 * Fake streamed replies for the HTTP providers: OpenAI's Responses API (named SSE events) and
 * Gemini's streamGenerateContent?alt=sse (data-only SSE, CRLF-separated as Google sends it).
 * The body is split at odd byte offsets so the reader has to join events across chunks.
 */
export function sseResponse(events: string[], chunk = 37): Response {
  const bytes = new TextEncoder().encode(events.join(''))
  return new Response(new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk))
      c.close()
    }
  }), { headers: { 'Content-Type': 'text/event-stream' } })
}

const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

/** An OpenAI Responses stream: reasoning summary parts, then answer text and/or function calls. */
export function openaiStream(opts: { summary?: string[][]; text?: string[]; calls?: { id: string; name: string; args?: object }[]; model?: string; status?: 'completed' | 'incomplete'; reason?: string }): Response {
  const out: string[] = [ev('response.created', { response: { id: 'resp_1', status: 'in_progress' } })]
  ;(opts.summary ?? []).forEach((part, i) => {
    out.push(ev('response.reasoning_summary_part.added', { item_id: 'rs_1', summary_index: i }))
    for (const d of part) out.push(ev('response.reasoning_summary_text.delta', { item_id: 'rs_1', summary_index: i, delta: d }))
  })
  for (const d of opts.text ?? []) out.push(ev('response.output_text.delta', { item_id: 'msg_1', delta: d }))
  for (const c of opts.calls ?? []) {
    const item = { type: 'function_call', id: 'fc_' + c.id, call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}) }
    out.push(ev('response.output_item.added', { item: { ...item, arguments: '' } }))
    out.push(ev('response.function_call_arguments.delta', { item_id: item.id, delta: item.arguments }))
    out.push(ev('response.output_item.done', { item }))
  }
  const status = opts.status ?? 'completed'
  out.push(ev(`response.${status}`, { response: { status, model: opts.model ?? 'my-model', usage: { input_tokens: 13, output_tokens: 7 }, ...(opts.reason ? { incomplete_details: { reason: opts.reason } } : {}) } }))
  return sseResponse(out)
}

const chunk = (data: object) => `data: ${JSON.stringify(data)}\r\n\r\n`

/** A Gemini stream: thought parts, then answer text and/or function calls (each with a thought signature). */
export function geminiStream(opts: { thoughts?: string[]; text?: string[]; calls?: { id?: string; name: string; args?: object }[]; finish?: string; model?: string }): Response {
  const out: string[] = []
  for (const t of opts.thoughts ?? []) out.push(chunk({ candidates: [{ content: { role: 'model', parts: [{ text: t, thought: true }] } }] }))
  for (const t of opts.text ?? []) out.push(chunk({ candidates: [{ content: { role: 'model', parts: [{ text: t }] } }] }))
  if (opts.calls?.length) {
    out.push(chunk({ candidates: [{ content: { role: 'model', parts: opts.calls.map((c, i) => ({ functionCall: { name: c.name, args: c.args ?? {}, ...(c.id ? { id: c.id } : {}) }, ...(i === 0 ? { thoughtSignature: 'c2lnbmF0dXJl' } : {}) })) } }] }))
  }
  out.push(chunk({ candidates: [{ content: { role: 'model', parts: [] }, finishReason: opts.finish ?? 'STOP' }], usageMetadata: { promptTokenCount: 13, candidatesTokenCount: 5, thoughtsTokenCount: 2 }, modelVersion: opts.model ?? 'my-model' }))
  return sseResponse(out)
}
