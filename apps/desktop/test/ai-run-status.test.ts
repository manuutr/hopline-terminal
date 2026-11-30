import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'

/** The run's clock, its quiet summary, an early Stop and the explain line (LIVENESS-AI.md, features 10 to 13). */

let release: (v: { runId: string }) => void = () => {}
const run = vi.fn(() => new Promise<{ runId: string }>((r) => (release = r)))
const cancel = vi.fn(async () => {})
vi.stubGlobal('window', {
  hopline: { agent: { run, onEvent: () => () => {}, reset: async () => {}, cancel, decide: async () => {} } },
  addEventListener: () => {},
  removeEventListener: () => {}
})

const { useUi } = await import('../src/renderer/src/store')
const { useAi } = await import('../src/renderer/src/features/ai/store')

describe('assistant run status', () => {
  beforeEach(() => {
    run.mockClear()
    cancel.mockClear()
    useUi.setState({ settings: { aiConfigured: true, hasApiKey: true } as Settings, tabs: [] })
    useAi.setState({ byTab: {} })
  })

  it('times the run and summarises an answered one', async () => {
    const asked = useAi.getState().ask('t1', 'why is bgp down?')
    const t = () => useAi.getState().byTab['t1']!
    expect(t().run?.from).toBe(0)
    release({ runId: 'r1' })
    await asked
    const { apply } = useAi.getState()
    apply({ type: 'step', runId: 'r1', tabId: 't1', stepId: 's1', command: 'show ip bgp summary', status: 'running', kind: 'read' })
    apply({ type: 'step', runId: 'r1', tabId: 't1', stepId: 's1', command: 'show ip bgp summary', status: 'ok', kind: 'read', durationMs: 900, bytes: 2100 })
    apply({ type: 'text', runId: 'r1', tabId: 't1', text: 'Neighbor 10.0.0.2 is Idle.' })
    apply({ type: 'done', runId: 'r1', tabId: 't1' })
    const last = t().entries.at(-1)!
    expect(t().runId).toBeUndefined()
    expect(t().lastRun).toMatchObject({ steps: 1, entryId: last.id })
    expect(t().lastRun!.ms).toBeGreaterThanOrEqual(0)
  })

  it('no summary for a run that ended with an error (a cancel ends with "Cancelled.")', async () => {
    const asked = useAi.getState().ask('t2', 'q')
    release({ runId: 'r2' })
    await asked
    useAi.getState().apply({ type: 'text', runId: 'r2', tabId: 't2', text: 'partial' })
    useAi.getState().apply({ type: 'done', runId: 'r2', tabId: 't2', error: 'Cancelled.' })
    expect(useAi.getState().byTab['t2']!.lastRun).toBeUndefined()
  })

  it('a Stop pressed before main returned the run id cancels it as soon as it does', async () => {
    const asked = useAi.getState().ask('t3', 'q')
    useAi.getState().cancel('t3')
    expect(cancel).not.toHaveBeenCalled()
    release({ runId: 'r3' })
    await asked
    expect(cancel).toHaveBeenCalledWith('r3')
  })

  it('an explain intent shows the short question and sends the full prompt', async () => {
    const asked = useAi.getState().ask('t4', 'Why did the device reject this (show ip bgp sumary)? Name the cause in one or two sentences.', 'output', 'Why did the device reject `show ip bgp sumary`?')
    release({ runId: 'r4' })
    await asked
    expect(useAi.getState().byTab['t4']!.entries[0]).toMatchObject({ kind: 'user', display: 'Why did the device reject `show ip bgp sumary`?' })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ prompt: expect.stringContaining('Name the cause') }))
  })
})
