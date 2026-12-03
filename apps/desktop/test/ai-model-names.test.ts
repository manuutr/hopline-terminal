import { describe, expect, it } from 'vitest'
import { missingModelMessage, missingOllamaModel, ollamaPullCommand } from '../src/shared/ollama'
import { modelDisplayName, runSummary } from '../src/renderer/src/features/ai/status'

describe('model display names (UX audit F18)', () => {
  it('names an Anthropic model by its registry label, everything else by its id', () => {
    expect(modelDisplayName('anthropic', 'claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelDisplayName(undefined, 'claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelDisplayName('anthropic', 'claude-custom-1')).toBe('claude-custom-1')
    expect(modelDisplayName('chatgpt', 'gpt-6.2-sol')).toBe('gpt-6.2-sol')
    expect(modelDisplayName('ollama', 'qwen3:8b')).toBe('qwen3:8b')
  })

  it('the answer footer uses the same name as the pill', () => {
    expect(runSummary(4200, 1, { provider: 'anthropic', model: 'claude-opus-5-5' })).toBe('Answered in 4.2s · 1 step · Opus 5.5')
  })
})

describe('Ollama missing model (UX audit F17)', () => {
  it('names the model, says the fix, and the renderer reads the model back', () => {
    const text = missingModelMessage('qwen3:8b')
    expect(text).toBe('qwen3:8b isn\'t on your Ollama server. Pull it with "ollama pull qwen3:8b" or choose another model.')
    expect(missingOllamaModel(text)).toBe('qwen3:8b')
    expect(ollamaPullCommand('qwen3:8b')).toBe('ollama pull qwen3:8b')
  })

  it('never names something that is not a model id (it would end up in a shell command)', () => {
    const text = missingModelMessage('x; rm -rf ~')
    expect(text).not.toContain('rm -rf')
    expect(missingOllamaModel(text)).toBeNull()
    expect(missingOllamaModel('-oops isn\'t on your Ollama server. Pull it')).toBeNull()
    expect(missingOllamaModel('Cannot reach the Ollama server.')).toBeNull()
  })
})
