import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'
import { MAX_THINKING, safeProvider } from '../src/main/llm/safe'
import type { LlmProvider } from '../src/main/llm/types'

/** Security review of PR #47: reasoning text is bounded for every provider, and in the panel. */

vi.stubGlobal('window', {
  netaira: { agent: { run: async () => ({ runId: 'r1' }), onEvent: () => () => {}, reset: async () => {}, cancel: async () => {}, decide: async () => {} } },
  addEventListener: () => {},
  removeEventListener: () => {}
})
const { useUi } = await import('../src/renderer/src/store')
const { useAi, MAX_PANEL_THINKING } = await import('../src/renderer/src/features/ai/store')

describe('reasoning text caps', () => {
  it('safeProvider forwards at most MAX_THINKING characters of reasoning per turn (OpenAI and Gemini have no cap of their own)', async () => {
    const chunk = 'a'.repeat(10_000) + ' '
    const flood: LlmProvider = {
      id: 'openai', capabilities: { tools: true, maxContext: 32_000, vision: false },
      turn: async (req) => {
        for (let i = 0; i < 100; i++) req.onThinking(chunk)
        return { message: { role: 'assistant', parts: [{ type: 'text', text: 'ok' }] }, stop: 'end' }
      }
    }
    let seen = 0
    await safeProvider(flood).turn({ system: 's', messages: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }], tools: [], signal: new AbortController().signal, onText: () => {}, onThinking: (t) => (seen += t.length) })
    expect(seen).toBeGreaterThan(0)
    expect(seen).toBeLessThanOrEqual(MAX_THINKING)
  })

  it('the panel keeps at most MAX_PANEL_THINKING characters of reasoning per answer', () => {
    useUi.setState({ settings: { aiConfigured: true, hasApiKey: true } as Settings, tabs: [] })
    useAi.setState({ byTab: {} })
    const { apply } = useAi.getState()
    for (let i = 0; i < 60; i++) apply({ type: 'thinking', runId: 'r1', tabId: 't1', text: 'b'.repeat(10_000) })
    const entry = useAi.getState().byTab['t1']!.entries.find((e) => e.kind === 'assistant')
    expect(entry?.kind === 'assistant' && entry.thinking.length).toBe(MAX_PANEL_THINKING)
  })
})
