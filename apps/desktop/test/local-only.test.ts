import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'
import { isOnDevice, localOnlyRefusal, localOnlySource, policyImpliesLocalOnly } from '@shared/local-only'
import { NO_LOCKS } from '@shared/policy'
import { providerAllowed } from '@shared/providers'
import { parsePolicy, PolicyService } from '../src/main/policy/policy'
import { Repo } from '../src/main/db/repo'
import { openDb } from '../src/main/db'
import { PolicyLockedError, SettingsService } from '../src/main/settings'
import { AiService } from '../src/main/llm/service'
import type { TurnRequest } from '../src/main/llm/types'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, ipcMain: { handle: () => {} } }))

/** 1.5: "Local only" (shared/local-only.ts). Enforced in main; the status bar only shows it. */

const policy = (body: object) => {
  const info = parsePolicy(JSON.stringify({ version: 1, ...body }), '/etc/netaira/policy.json')
  if (info.state !== 'active') throw new Error(info.state === 'invalid' ? info.error : 'no policy')
  return new PolicyService(info)
}

describe('on-device classification', () => {
  it.each([
    ['http://127.0.0.1:11434', true],
    ['http://localhost:11434', true],
    ['http://LOCALHOST:11434', true],
    ['https://localhost', true],
    ['http://[::1]:11434', true],
    ['http://127.1:11434', true], // the URL parser reads it as 127.0.0.1, as the OS does
    ['http://127.255.255.254:11434', true],
    ['http://0x7f.1:11434', true], // 127.0.0.1 in hex: still loopback after parsing
    ['http://localhost.evil.com:11434', false],
    ['http://127.0.0.1.evil.com:11434', false],
    ['http://evil.com#@127.0.0.1:11434', false],
    ['http://127.0.0.1:11434@evil.com', false],
    ['http://user:pw@127.0.0.1:11434', false], // credentials: not a valid endpoint at all
    ['http://10.0.0.5:11434', false],
    ['http://192.168.1.20:11434', false],
    ['http://0.0.0.0:11434', false],
    ['http://[::ffff:127.0.0.1]:11434', false], // conservative: only the plain forms count
    ['http://gpu-box:11434', false],
    ['ftp://127.0.0.1', false],
    ['127.0.0.1:11434', false], // no scheme: the parser reads "127.0.0.1:" as the scheme
    ['', false]
  ])('ollama at %s → %s', (endpoint, local) => {
    expect(isOnDevice('ollama', endpoint)).toBe(local)
  })

  it('no cloud provider or account is on-device, whatever the endpoint', () => {
    for (const p of ['anthropic', 'openai', 'gemini', 'chatgpt', 'copilot']) expect(isOnDevice(p, 'http://127.0.0.1:11434')).toBe(false)
    expect(isOnDevice('ollama', undefined)).toBe(false)
  })
})

describe('policy', () => {
  it('assistantLocalOnly is a documented key; unknown keys still fail closed', () => {
    expect(policy({ assistantLocalOnly: true }).locks.assistantLocalOnly).toBe(true)
    expect(policy({ assistantLocalOnly: false }).locks.assistantLocalOnly).toBe(false)
    expect(parsePolicy('{"version":1,"assistantLocalOnly":"yes"}', 'p').state).toBe('invalid')
    expect(NO_LOCKS.assistantLocalOnly).toBe(false)
  })

  it('provider rules that only allow loopback Ollama imply local only', () => {
    const loop = ['http://127.0.0.1:11434']
    expect(policyImpliesLocalOnly({ allowedProviders: ['ollama'], allowedOllamaEndpoints: loop })).toBe(true)
    expect(policyImpliesLocalOnly({ allowedProviders: ['ollama'], allowedOllamaEndpoints: ['http://localhost:11434', 'http://[::1]:11434'] })).toBe(true)
    expect(policyImpliesLocalOnly({ allowedProviders: ['ollama'], allowedOllamaEndpoints: null })).toBe(false)
    expect(policyImpliesLocalOnly({ allowedProviders: ['ollama'], allowedOllamaEndpoints: [...loop, 'https://gpu-box:11434'] })).toBe(false)
    expect(policyImpliesLocalOnly({ allowedProviders: ['ollama', 'anthropic'], allowedOllamaEndpoints: loop })).toBe(false)
    expect(policyImpliesLocalOnly({ allowedProviders: [], allowedOllamaEndpoints: loop })).toBe(false)
    expect(policyImpliesLocalOnly({ allowedProviders: null, allowedOllamaEndpoints: loop })).toBe(false)
    expect(policy({ allowedProviders: ['ollama'], allowedOllamaEndpoints: ['http://localhost:11434/'] }).locks.assistantLocalOnly).toBe(true)
    expect(policy({ allowedProviders: ['ollama'] }).locks.assistantLocalOnly).toBe(false)
  })

  it('refuses every provider and endpoint that is not on-device', () => {
    const p = policy({ name: 'NetOps', assistantLocalOnly: true })
    expect(p.providerRefusal('anthropic')).toMatch(/^Local only: The team policy keeps the assistant on this machine, and Anthropic is not on this machine/)
    expect(p.providerRefusal('copilot')).toMatch(/GitHub Copilot is not on this machine/)
    expect(p.providerRefusal('ollama', 'http://gpu-box:11434')).toMatch(/the Ollama server gpu-box:11434 is not on this machine/)
    expect(p.providerRefusal('ollama', 'http://localhost.evil.com:11434')).toMatch(/not on this machine/)
    expect(p.providerRefusal('ollama', 'http://127.0.0.1:11434')).toBeNull()
    expect(p.providerRefusal('ollama', 'http://[::1]:11434')).toBeNull()
  })

  it('contradictory rules combine: local only plus a remote-only server list leaves nothing usable', () => {
    const p = policy({ assistantLocalOnly: true, allowedOllamaEndpoints: ['https://gpu-box:11434'] })
    expect(p.providerRefusal('ollama', 'https://gpu-box:11434')).toMatch(/Local only/)
    expect(p.providerRefusal('ollama', 'http://127.0.0.1:11434')).toMatch(/not allowed by the team policy/)
    expect(p.providerRefusal('anthropic')).toMatch(/Local only/)
  })

  it('the provider pickers offer only Ollama', () => {
    const locks = policy({ assistantLocalOnly: true }).locks
    expect(providerAllowed('anthropic', locks)).toBe(false)
    expect(providerAllowed('ollama', locks)).toBe(true)
    expect(providerAllowed('openai', NO_LOCKS, true)).toBe(false)
    expect(providerAllowed('openai', NO_LOCKS, false)).toBe(true)
  })
})

describe('the user setting', () => {
  const settingsWith = (locks = NO_LOCKS) => new SettingsService(new Repo(openDb(':memory:')), undefined, undefined, () => locks)

  it('is off by default; a policy forces it on and refuses turning it off', () => {
    expect(settingsWith().get().aiLocalOnly).toBe(false)
    const s = settingsWith(policy({ assistantLocalOnly: true }).locks)
    expect(s.get().aiLocalOnly).toBe(true)
    expect(() => s.update({ aiLocalOnly: false })).toThrow(PolicyLockedError)
    expect(s.update({ aiLocalOnly: true }).aiLocalOnly).toBe(true)
  })

  it('a cloud provider or a remote Ollama server is not "configured" while it is on', () => {
    const s = settingsWith()
    s.update({ aiProvider: 'ollama', ollamaModel: 'qwen3:8b', ollamaEndpoint: 'https://gpu-box:11434' })
    expect(s.get().aiConfigured).toBe(true)
    expect(s.update({ aiLocalOnly: true }).aiConfigured).toBe(false)
    expect(s.update({ ollamaEndpoint: 'http://127.0.0.1:11434' }).aiConfigured).toBe(true)
  })

  it('localOnlySource: the policy wins over the setting', () => {
    expect(localOnlySource({ assistantLocalOnly: true }, { aiLocalOnly: true })).toBe('policy')
    expect(localOnlySource({ assistantLocalOnly: false }, { aiLocalOnly: true })).toBe('setting')
    expect(localOnlySource(null, null)).toBeNull()
    expect(localOnlyRefusal('openai', undefined, 'setting')).toMatch(/Keep the assistant on this machine is on/)
  })
})

describe('main refuses, whatever the window asks', () => {
  const KEY = 'sk-ant-api03-LOCAL-ONLY-CANARY'
  function fake(p: Partial<Settings>) {
    let s = { aiProvider: 'anthropic', aiModel: 'claude-opus-5-5', ollamaEndpoint: 'http://127.0.0.1:11434', ollamaModel: 'qwen3:8b', egressLog: false, aiLocalOnly: false, ...p } as Settings
    return {
      settings: { get: () => ({ ...s, aiConfigured: true }), apiKey: async () => KEY } as never,
      set: (patch: Partial<Settings>) => void (s = { ...s, ...patch })
    }
  }
  const req = (): TurnRequest => ({ system: 's', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }], tools: [], signal: new AbortController().signal, onText: () => {} }) as unknown as TurnRequest

  it('no provider, connect check, model list or account sign-in reaches a non-local model', async () => {
    const f = fake({ aiLocalOnly: true })
    const testAnthropic = vi.fn()
    const testOllama = vi.fn(async () => ({ ok: true, code: 'ok', message: 'ok' }) as never)
    const ai = new AiService(f.settings, { testAnthropic: testAnthropic as never, testOllama, cloudFetch: (() => { throw new Error('network') }) as never })
    await expect(ai.provider()).rejects.toThrow(/^Local only: Keep the assistant on this machine is on/)
    expect(await ai.test({ provider: 'anthropic', model: 'claude-opus-5-5', key: KEY })).toMatchObject({ ok: false, code: 'policy' })
    expect(await ai.test({ provider: 'openai', model: 'gpt-5.4-mini', key: 'sk-x' })).toMatchObject({ ok: false, code: 'policy' })
    expect(await ai.test({ provider: 'ollama', model: 'qwen3:8b', endpoint: 'https://gpu-box:11434' })).toMatchObject({ ok: false, code: 'policy' })
    expect(await ai.ollamaModels('http://localhost.evil.com:11434')).toMatchObject({ ok: false, code: 'policy' })
    expect(await ai.account('copilot', 'start')).toMatchObject({ phase: 'error', message: expect.stringMatching(/Local only/) })
    expect(await ai.health()).toMatchObject({ ok: false, policy: expect.stringMatching(/Local only/) })
    expect(testAnthropic).not.toHaveBeenCalled()
    // On-device passes the rule (and reaches the stubbed check).
    expect(await ai.test({ provider: 'ollama', model: 'qwen3:8b', endpoint: 'http://127.0.0.1:11434' })).toMatchObject({ ok: true })
    expect(testOllama).toHaveBeenCalledTimes(1)
  })

  it('turning it on mid-run stops the next request of a provider built before', async () => {
    const f = fake({})
    const ai = new AiService(f.settings, { anthropicBaseURL: 'http://127.0.0.1:9' })
    const p = await ai.provider()
    f.set({ aiLocalOnly: true })
    await expect(p.turn(req())).rejects.toThrow(/Local only/)
  })

  it('a policy with assistantLocalOnly refuses in main even when the setting is off', async () => {
    const ai = new AiService(fake({ aiLocalOnly: false }).settings, { policy: policy({ assistantLocalOnly: true }) })
    await expect(ai.provider()).rejects.toThrow(/^Local only: The team policy keeps the assistant on this machine/)
  })
})
