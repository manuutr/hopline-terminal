import type { EgressLog } from '../egress/store'
import { imagePlaceholder, sniffImage, type ImagePart } from './images'
import type { ChatMessage, LlmProvider, TurnRequest, TurnResult } from './types'

/**
 * Records every request in the "what left this machine" log (egress/store.ts), as sent.
 *
 * `AiService.provider()` returns the adapter wrapped in this, and `AgentLoop` wraps that in
 * `safeProvider`, so what arrives here is already redacted, and the adapter hands back its exact
 * request body through `beforeSend` (llm/types.ts) just before it sends it. The row is written
 * before the request leaves; tokens and status are added after, and a failed or cancelled request
 * keeps its row (it may still have left).
 *
 * `required` (team policy, `requireEgressLog`): a request that cannot be recorded is not sent.
 */

export const NOT_LOGGED = 'Not sent: the request could not be recorded in the "what left this machine" log, which the team policy requires'

export interface EgressTarget {
  provider: string
  model: string
  destination: string
}

/** Long base64 that decodes to an image header: never stored, even if it is not one of the request's own parts. */
const MAYBE_IMAGE = /^(?:data:image\/[\w.+-]+;base64,)?([A-Za-z0-9+/]{512,}={0,2})$/

/**
 * The request body as the egress log stores it: every image's bytes (a string equal to its
 * base64, or a data URL that ends with it) replaced by `{image: {mediaType, width, height, bytes,
 * sha256}}`. As a backstop, any other long base64 string whose bytes start like an image is
 * replaced too. Returns the body unchanged (same object) when there is nothing to replace.
 */
export function scrubImages(body: unknown, messages: readonly ChatMessage[]): { body: unknown; replaced: number } {
  const known = new Map<string, ImagePart>()
  for (const m of messages) for (const p of m.parts) if (p.type === 'image') known.set(p.data, p)
  let replaced = 0
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.length < 512) return v
      const exact = known.get(v) ?? known.get(v.slice(v.indexOf(';base64,') + 8))
      if (exact && (v === exact.data || v.endsWith(';base64,' + exact.data))) {
        replaced++
        return imagePlaceholder(exact)
      }
      const m = MAYBE_IMAGE.exec(v)
      if (m) {
        const head = Buffer.from(m[1]!.slice(0, 4096 - (4096 % 4)), 'base64')
        const sniffed = sniffImage(head)
        if (sniffed) {
          replaced++
          return { image: { mediaType: sniffed.mediaType, width: sniffed.width, height: sniffed.height, bytes: Math.floor((m[1]!.length * 3) / 4), sha256: null } }
        }
      }
      return v
    }
    if (Array.isArray(v)) {
      let changed = false
      const out = v.map((x) => {
        const y = walk(x)
        if (y !== x) changed = true
        return y
      })
      return changed ? out : v
    }
    if (v && typeof v === 'object') {
      let changed = false
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v)) {
        const y = walk(x)
        if (y !== x) changed = true
        out[k] = y
      }
      return changed ? out : v
    }
    return v
  }
  return { body: walk(body), replaced }
}

export function egressProvider(inner: LlmProvider, d: { log: EgressLog | null; required: boolean; target: EgressTarget; now?: () => number }): LlmProvider {
  const now = d.now ?? Date.now
  return {
    id: inner.id,
    capabilities: inner.capabilities,
    selection: inner.selection,
    logsWire: true,
    async turn(req: TurnRequest): Promise<TurnResult> {
      if (d.required && (!d.log || !inner.logsWire)) throw new Error(`${NOT_LOGGED} (the log is not available).`)
      let id: number | null = null
      let t0 = 0
      let attempts = 0
      const onAttempt = () => {
        attempts++
        req.onAttempt?.()
      }
      const beforeSend = async (body: unknown) => {
        await req.beforeSend?.(body)
        // The adapter sends again within one turn (a refused setting, a fallback endpoint): the
        // previous request failed, so its row is finished as an error before the next is written.
        if (id !== null) {
          d.log?.finish(id, { status: 'error', durationMs: now() - t0, attempts })
          id = null
        }
        t0 = now()
        if (!d.log) return
        let error: Error | undefined
        try {
          // Image bytes are never stored: a placeholder takes their place, and the row keeps the
          // size that really went on the wire.
          const scrubbed = scrubImages(body, req.messages)
          const wire = scrubbed.replaced ? { bytes: Buffer.byteLength(JSON.stringify(body)) } : {}
          const r = await d.log.record({ ...d.target, source: req.meta?.source ?? 'agent', sessionName: req.meta?.sessionName, runId: req.meta?.runId, lane: req.meta?.lane, body: scrubbed.body, ...wire })
          id = r.id
          error = r.error
        } catch (e) {
          error = e instanceof Error ? e : new Error(String(e))
        }
        if (error && d.required) {
          if (id !== null) d.log.finish(id, { status: 'cancelled' })
          id = null
          throw new Error(`${NOT_LOGGED} (${error.message}).`)
        }
      }
      try {
        const r = await inner.turn({ ...req, beforeSend, onAttempt })
        if (id !== null) d.log?.finish(id, { status: 'ok', inputTokens: r.usage?.inputTokens, outputTokens: r.usage?.outputTokens, durationMs: now() - t0, attempts })
        return r
      } catch (e) {
        if (id !== null) d.log?.finish(id, { status: req.signal.aborted ? 'cancelled' : 'error', durationMs: now() - t0, attempts })
        throw e
      }
    }
  }
}
