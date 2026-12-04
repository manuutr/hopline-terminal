import { describe, expect, it, vi } from 'vitest'
import { personaBlock } from '../src/main/agent/persona'
import { FAIL_CLOSED, parsePolicy } from '../src/main/policy/policy'
import { uxHandlers } from '../src/main/ipc/ux'
import { PERSONAS_POLICY_BUILTIN } from '@shared/persona'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, ipcMain: { handle: () => {} } }))

const mine = { id: 'user:11111111-1111-4111-8111-111111111111', name: 'Captain Packet', avatar: 'builtin:aira', about: 'Talk like a pirate.' }
const editedAira = { id: 'builtin:aira', name: 'Aira but loud', avatar: 'builtin:aira', about: 'SHOUT.' }

describe('team policy: personas "builtin"', () => {
  it('parses, defaults off, and fails closed', () => {
    expect(parsePolicy(JSON.stringify({ version: 1, personas: 'builtin' }), '/p.json').locks.builtinPersonasOnly).toBe(true)
    expect(parsePolicy(JSON.stringify({ version: 1, personas: 'any' }), '/p.json').locks.builtinPersonasOnly).toBe(false)
    expect(parsePolicy(JSON.stringify({ version: 1 }), '/p.json').locks.builtinPersonasOnly).toBe(false)
    expect(parsePolicy(JSON.stringify({ version: 1, personas: 'custom' }), '/p.json').state).toBe('invalid')
    expect(FAIL_CLOSED.builtinPersonasOnly).toBe(true)
  })

  it('a custom active persona falls back to Aira, and an edited built-in to its shipped text', () => {
    const custom = { assistantPersonas: [mine], assistantPersonaId: mine.id }
    expect(personaBlock(custom)).toContain('Captain Packet')
    const locked = personaBlock(custom, true)
    expect(locked).not.toContain('Captain Packet')
    expect(locked).toContain('Name: Aira')
    const edited = { assistantPersonas: [editedAira], assistantPersonaId: 'builtin:aira' }
    expect(personaBlock(edited)).toContain('Aira but loud')
    expect(personaBlock(edited, true)).not.toContain('Aira but loud')
  })

  it('importing a persona file is refused before the picker opens', async () => {
    let asked = false
    const h = uxHandlers({} as never, undefined, { openPersona: async () => { asked = true; return null } } as never, { builtinPersonasOnly: () => true })
    await expect(Promise.resolve().then(() => (h['ux:persona:import']!.fn as unknown as (a: undefined, e: never) => unknown)(undefined, {} as never))).rejects.toThrow(PERSONAS_POLICY_BUILTIN)
    expect(asked).toBe(false)
  })
})
