import type { ClientProcess, Serve } from '../src/main/llm/account-clients'

/**
 * A stand-in for `codex app-server` (JSON-RPC over stdio, Codex CLI 0.172.0 shapes): answers
 * initialize, thread/start and turn/start, then plays the turn the test scripts. Records every
 * message the client wrote, the args and the env, so tests can check the lockdown and the requests.
 */
export type Emit = (method: string, params?: Record<string, unknown>) => void
export interface TurnScript {
  (turn: { prompt: string; params: Record<string, unknown>; emit: Emit; request: (method: string, params?: unknown) => void; done: (status?: 'completed' | 'failed' | 'interrupted', error?: string) => void }): void | Promise<void>
}

export function fakeCodexServer(script: TurnScript, opts: { model?: string } = {}) {
  const calls: { args: string[]; cwd: string; env: NodeJS.ProcessEnv; sent: Record<string, unknown>[] }[] = []
  const serve: Serve = (_bin, args, { cwd, env }) => {
    const call = { args, cwd, env, sent: [] as Record<string, unknown>[] }
    calls.push(call)
    const lines: ((l: string) => void)[] = []
    let exit!: (code: number | null) => void
    const exited = new Promise<number | null>((r) => (exit = r))
    let closed = false
    const out = (m: unknown) => queueMicrotask(() => { if (!closed) for (const cb of lines) cb(JSON.stringify(m)) })
    const thread = 'thread-1', turnId = 'turn-1'
    const proc: ClientProcess = {
      write(line) {
        const m = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> }
        call.sent.push(m as Record<string, unknown>)
        if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'fake/0.172.0' } })
        else if (m.method === 'thread/start') {
          out({ id: m.id, result: { thread: { id: thread }, model: (m.params?.['model'] as string) || opts.model || 'gpt-6.2-sol' } })
        } else if (m.method === 'turn/start') {
          out({ id: m.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
          const input = (m.params?.['input'] as { text: string }[])[0]!.text
          const emit: Emit = (method, params = {}) => out({ method, params: { threadId: thread, turnId, ...params } })
          let rid = 1000
          queueMicrotask(() => void script({
            prompt: input, params: m.params ?? {}, emit,
            request: (method, params) => out({ id: rid++, method, params }),
            done: (status = 'completed', error) => emit('turn/completed', { turn: { id: turnId, status, error: error ? { message: error } : null, items: [] } })
          }))
        }
      },
      end() { closed = true; exit(0) },
      kill() { closed = true; exit(null) },
      onLine(cb) { lines.push(cb) },
      onStderr() {},
      exited
    }
    return proc
  }
  return { serve, calls }
}

/** A turn that thinks in deltas, then answers in deltas. */
export function thinkThenAnswer(reasoning: string[], answer: string[], usage = { inputTokens: 40, outputTokens: 9 }): TurnScript {
  return async ({ emit, done }) => {
    emit('turn/started', { turn: { id: 'turn-1' } })
    emit('item/started', { item: { id: 'r1', type: 'reasoning', summary: [], content: [] } })
    for (const d of reasoning) emit('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: d, summaryIndex: 0 })
    emit('item/completed', { item: { id: 'r1', type: 'reasoning', summary: [reasoning.join('')], content: [] } })
    emit('item/started', { item: { id: 'm1', type: 'agentMessage', text: '' } })
    for (const d of answer) emit('item/agentMessage/delta', { itemId: 'm1', delta: d })
    emit('item/completed', { item: { id: 'm1', type: 'agentMessage', text: answer.join('') } })
    emit('thread/tokenUsage/updated', { tokenUsage: { total: { ...usage, totalTokens: 0 }, last: { ...usage } } })
    done()
  }
}
