import { z } from 'zod'
import type { AiTestCode, AiTestResult } from '@shared/types'

/**
 * What the HTTP providers (OpenAI Responses, OpenAI Chat Completions, Gemini) share: bounded body
 * reads, a bounded server-sent-events reader, fixed error messages (an error body can echo the key,
 * the request or device output, so it is never shown), and the dev-build event log.
 */

export class CloudError extends Error {
  /** An HTTP 400 whose error names a request setting (reasoning, effort, thinking): sent again with less. */
  setting = false
  constructor(readonly code: AiTestCode, message: string) { super(message) }
}

/**
 * Whether a refused request's error names a setting (its `param`, message or details match `words`).
 * Read only to decide on a retry; the text is never shown.
 */
export function namesSetting(data: unknown, words: RegExp): boolean {
  const e = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined
  if (!e || typeof e !== 'object') return false
  const { param, message, details } = e as { param?: unknown; message?: unknown; details?: unknown }
  const text = [param, message, Array.isArray(details) ? JSON.stringify(details) : ''].filter((x) => typeof x === 'string').join(' ').slice(0, 4000)
  return words.test(text)
}

/**
 * The reasoning or thinking setting that worked, per provider and model (an index into the
 * provider's list, best first), so a later request starts there instead of being refused again.
 */
const rungs = new Map<string, number>()
export const settingRung = {
  get: (key: string): number => rungs.get(key) ?? 0,
  set(key: string, rung: number): void {
    rungs.delete(key)
    rungs.set(key, rung)
    while (rungs.size > 200) rungs.delete(rungs.keys().next().value!)
  }
}

export function failure(error: unknown): AiTestResult {
  if (error instanceof CloudError) return { ok: false, code: error.code, message: error.message }
  return { ok: false, code: 'network', message: 'Could not reach the model API. Check the connection and try again.' }
}

// Bound the decoded body even when the server omits Content-Length or uses compression.
export async function readJson(response: Response, limit = 2 * 1024 * 1024): Promise<unknown> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new CloudError('other', 'The model response exceeded 2 MiB.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  // A JSON parser error can quote the input. Never forward it to the UI or diagnostics.
  try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch { return null }
}

/** A failed response as a fixed, user-facing error (never the body's own text). */
export function httpError(r: Response, data: unknown, host: string, hint = 'Check that the model supports chat and function calling.'): CloudError {
  const err = z.object({ error: z.object({ code: z.union([z.string(), z.number()]).optional(), status: z.string().optional() }) }).safeParse(data).data?.error
  const code = typeof err?.code === 'string' ? err.code : err?.status
  if (r.status === 401 || code === 'invalid_api_key' || (r.status === 400 && code === 'INVALID_ARGUMENT' && /API_KEY/.test(JSON.stringify(data ?? '').slice(0, 2000)))) return new CloudError('invalid_key', 'The provider rejected this API key.')
  if (r.status === 403) return new CloudError('no_access', 'This key does not have permission to use the model.')
  if (r.status === 404) return new CloudError('model_not_found', 'The provider could not find this model for your account.')
  if (r.status === 402 || code === 'insufficient_quota' || code === 'credit_balance_exhausted') return new CloudError('no_credits', 'Check your API project’s quota and billing.')
  if (r.status === 429) return new CloudError('rate_limit', 'The provider rate-limited this request. Check your quota and try again.')
  return new CloudError(r.status >= 500 ? 'overloaded' : 'other', `${host} returned HTTP ${r.status}. ${hint}`)
}

/**
 * Reads a server-sent-events body: each event's `data:` lines joined, parsed as JSON and handed
 * over with the `event:` name (if any). At most 16 MiB per response; a line that is not JSON
 * (a comment, `[DONE]`) is skipped.
 */
export async function readSse(response: Response, on: (data: unknown, event: string) => void, signal: AbortSignal): Promise<void> {
  if (!response.body) throw new CloudError('other', 'The provider returned an empty stream.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  const abort = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', abort, { once: true })
  let buf = '', size = 0
  const flush = (block: string) => {
    let event = '', data = ''
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).replace(/^ /, '')
    }
    if (!data || data === '[DONE]') return
    let parsed: unknown
    try { parsed = JSON.parse(data) } catch { return }
    on(parsed, event)
  }
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 16 * 1024 * 1024) throw new CloudError('other', 'The model response exceeded 16 MiB.')
      buf += value
      let at: number
      while ((at = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, at)
        buf = buf.slice(at).replace(/^\r?\n\r?\n/, '')
        flush(block)
      }
    }
    if (buf.trim()) flush(buf)
  } catch (e) {
    await reader.cancel().catch(() => {})
    throw e
  } finally {
    signal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
  signal.throwIfAborted()
}

let eventLog: ((line: string) => void) | null = null

/** Development builds: log one line per streamed provider event, by type only (never its text). */
export function setProviderEventLog(log: ((line: string) => void) | null): void {
  eventLog = log
}

export function providerEvent(provider: string, type: string): void {
  eventLog?.(`[provider-event] ${provider} ${type.replace(/[^\w./:-]/g, '').slice(0, 80)}`)
}
