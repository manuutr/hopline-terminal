import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BUILTIN_AVATARS,
  BUILTIN_PERSONAS,
  PERSONA_CAPABILITIES,
  PERSONA_CATEGORIES,
  PERSONA_LIMITS,
  PERSONA_TEMPLATES,
  RETIRED_AVATARS,
  personaFromTemplate,
  personaOfTemplate,
  resolvePersonas,
  searchTemplates,
  templatePersona,
  templateUse,
  validAvatar,
  type Persona
} from '@shared/persona'
import { parsePersonaFile } from '../src/main/agent/persona'
import { PersonaSchema, SettingsPatch } from '../src/main/ipc/schemas'
import { uxHandlers } from '../src/main/ipc/ux'
import { UxStore } from '../src/main/ux'
import { AVATARS, avatarSrc } from '../src/renderer/src/features/ai/avatars'

const ids = (groups: ReturnType<typeof searchTemplates>) => groups.flatMap((g) => g.templates.map((t) => t.id))

describe('persona templates: data', () => {
  it('ships 10 templates; the four built-ins are among them with their shipped text', () => {
    expect(PERSONA_TEMPLATES).toHaveLength(10)
    for (const b of BUILTIN_PERSONAS) expect(templatePersona(PERSONA_TEMPLATES.find((t) => t.id === b.id)!)).toEqual(b)
    expect(BUILTIN_PERSONAS.map((p) => p.id)).toEqual(['builtin:aira', 'builtin:reviewer', 'builtin:teacher', 'builtin:terse'])
  })

  it('every template passes the settings schema, as itself and as a persona of your own', () => {
    for (const t of PERSONA_TEMPLATES) {
      expect(PersonaSchema.safeParse(templatePersona(t)).success, t.id).toBe(true)
      expect(PersonaSchema.safeParse(personaOfTemplate(t)).success, t.id).toBe(true)
      expect(t.about.length, t.id).toBeLessThanOrEqual(PERSONA_LIMITS.about)
      expect(t.name.length, t.id).toBeLessThanOrEqual(PERSONA_LIMITS.name)
    }
  })

  it('ids, names and avatars are unique; every avatar id resolves to its own image', () => {
    expect(new Set(PERSONA_TEMPLATES.map((t) => t.id)).size).toBe(PERSONA_TEMPLATES.length)
    expect(new Set(PERSONA_TEMPLATES.map((t) => t.name)).size).toBe(PERSONA_TEMPLATES.length)
    expect(new Set(PERSONA_TEMPLATES.map((t) => t.avatar)).size).toBe(PERSONA_TEMPLATES.length)
    for (const t of PERSONA_TEMPLATES) {
      expect(BUILTIN_AVATARS as readonly string[], t.id).toContain(t.avatar)
      expect(t.avatar in AVATARS, t.id).toBe(true)
      expect(avatarSrc(t.avatar), t.id).not.toBe(t.avatar === 'builtin:aira' ? '' : AVATARS['builtin:aira'].src)
    }
    expect(Object.keys(AVATARS).sort()).toEqual([...BUILTIN_AVATARS].sort())
    // Each built-in is its own mascot tile: a WebP named after its id, no two sharing a file.
    for (const id of BUILTIN_AVATARS) expect(AVATARS[id].src, id).toMatch(new RegExp(`/${id.slice('builtin:'.length)}(?:-[\\w-]+)?\\.webp$`))
    expect(new Set(Object.values(AVATARS).map((a) => a.src)).size).toBe(BUILTIN_AVATARS.length)
  })

  it('the mascot tiles are 256 px WebPs, small enough to ship as files', () => {
    const dir = join(__dirname, '../src/renderer/src/assets/avatars')
    const tiles = readdirSync(dir).filter((f) => f.endsWith('.webp'))
    expect(tiles.sort()).toEqual(BUILTIN_AVATARS.map((id) => `${id.slice('builtin:'.length)}.webp`).sort())
    for (const f of tiles) {
      const b = readFileSync(join(dir, f))
      expect(b.subarray(0, 4).toString('latin1') + b.subarray(8, 16).toString('latin1'), f).toBe('RIFFWEBPVP8X')
      // VP8X: alpha flag (the corners are transparent), then canvas width-1 and height-1 as 24-bit LE.
      expect(b[20]! & 0x10, f).toBe(0x10)
      expect([b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1], f).toEqual([256, 256])
      expect(b.length, f).toBeLessThan(24_000)
    }
  })

  it('every mascot but Aira (who has a loop per pose) has one 256 px animated loop', () => {
    const dir = join(__dirname, '../src/renderer/src/assets/avatars/clips')
    const others = BUILTIN_AVATARS.filter((id) => id !== 'builtin:aira').map((id) => `${id.slice('builtin:'.length)}.webp`)
    expect(readdirSync(dir).sort()).toEqual(others.sort())
    for (const f of others) {
      const b = readFileSync(join(dir, f))
      expect(b.subarray(0, 4).toString('latin1') + b.subarray(8, 16).toString('latin1'), f).toBe('RIFFWEBPVP8X')
      expect(b[20]! & 0x02, f + ' is animated').toBe(0x02)
      expect([b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1], f).toEqual([256, 256])
      expect(b.length, f).toBeLessThan(320_000)
    }
  })

  it('a persona saved with a retired mascot stays valid; the picker offers only the ten', () => {
    for (const [old, now] of Object.entries(RETIRED_AVATARS)) {
      expect(validAvatar(old), old).toBe(true)
      expect(BUILTIN_AVATARS as readonly string[], old).not.toContain(old)
      expect(BUILTIN_AVATARS as readonly string[], old).toContain(now)
    }
    expect(BUILTIN_AVATARS).toHaveLength(10)
  })

  it('every category and capability is known, and each category has a template', () => {
    const cats = PERSONA_CATEGORIES.map((c) => c.id as string)
    for (const t of PERSONA_TEMPLATES) {
      expect(cats, t.id).toContain(t.category)
      expect(t.comesWith.length, t.id).toBeGreaterThan(0)
      for (const c of t.comesWith) expect(Object.keys(PERSONA_CAPABILITIES), `${t.id} ${c}`).toContain(c)
      expect(t.description.length, t.id).toBeLessThanOrEqual(90)
      expect(t.example.ask && t.example.answer && t.firstSteps, t.id).toBeTruthy()
    }
    for (const c of cats) expect(PERSONA_TEMPLATES.some((t) => t.category === c), c).toBe(true)
  })

  it('every new template tells the model not to claim what it did not run', () => {
    for (const t of PERSONA_TEMPLATES.filter((x) => !BUILTIN_PERSONAS.some((b) => b.id === x.id))) expect(t.about, t.id).toMatch(/never say you ran a command or applied a change/)
  })
})

describe('persona templates: search and filter', () => {
  it('no query and All: every template, grouped in category order', () => {
    const groups = searchTemplates('')
    expect(groups.map((g) => g.category)).toEqual(PERSONA_CATEGORIES.map((c) => c.id))
    expect(ids(groups)).toHaveLength(10)
    expect(groups[0]!.templates.map((t) => t.name)).toEqual(['BGP doctor', 'Wireless RF helper'])
  })

  it('matches name, description and category, case-insensitively; every word must match', () => {
    expect(ids(searchTemplates('bgp'))).toEqual(['builtin:bgp'])
    expect(ids(searchTemplates('BGP'))).toEqual(['builtin:bgp'])
    expect(ids(searchTemplates('method of procedure'))).toEqual(['builtin:mop'])
    expect(ids(searchTemplates('security'))).toEqual(['builtin:firewall'])
    expect(ids(searchTemplates('  docs  '))).toEqual(['builtin:handover'])
    expect(searchTemplates('bgp firewall')).toEqual([])
    expect(searchTemplates('zzz')).toEqual([])
  })

  it('a category narrows the list, and combines with the query', () => {
    expect(ids(searchTemplates('', 'changes'))).toEqual(['builtin:reviewer', 'builtin:mop', 'builtin:rollback'])
    expect(ids(searchTemplates('', 'style'))).toEqual(['builtin:aira', 'builtin:terse'])
    expect(ids(searchTemplates('rollback', 'changes'))).toEqual(['builtin:reviewer', 'builtin:rollback'])
    expect(ids(searchTemplates('way back', 'changes'))).toEqual(['builtin:rollback'])
    expect(searchTemplates('bgp', 'security')).toEqual([])
  })
})

describe('persona templates: using one', () => {
  const bgp = PERSONA_TEMPLATES.find((t) => t.id === 'builtin:bgp')!
  const aira = PERSONA_TEMPLATES.find((t) => t.id === 'builtin:aira')!

  it('a new template makes a persona of your own that records where it came from', () => {
    const p = personaOfTemplate(bgp)
    expect(p).toMatchObject({ name: 'BGP doctor', avatar: 'builtin:bgp', about: bgp.about, templateId: 'builtin:bgp' })
    expect(p.id).toMatch(/^user:[0-9a-f-]{36}$/)
    expect(SettingsPatch.safeParse({ assistantPersonas: [p] }).success).toBe(true)
  })

  it('"Use" creates, switches to the persona made from it, or is the active one', () => {
    const all = resolvePersonas([])
    expect(templateUse(bgp, all, 'builtin:aira')).toEqual({ kind: 'create' })
    expect(templateUse(aira, all, 'builtin:aira').kind).toBe('active')
    expect(templateUse(aira, all, 'builtin:terse').kind).toBe('switch')
    const mine: Persona = { ...personaOfTemplate(bgp), name: 'My BGP' }
    const withMine = resolvePersonas([mine])
    expect(personaFromTemplate('builtin:bgp', withMine)?.id).toBe(mine.id)
    expect(templateUse(bgp, withMine, 'builtin:aira')).toEqual({ kind: 'switch', persona: mine })
    expect(templateUse(bgp, withMine, mine.id).kind).toBe('active')
  })

  it('templateId is optional and must look like a built-in id', () => {
    const p = personaOfTemplate(bgp)
    expect(PersonaSchema.safeParse({ ...p, templateId: 'builtin:gone' }).success).toBe(true)
    expect(PersonaSchema.safeParse({ ...p, templateId: 'user:x' }).success).toBe(false)
    expect(PersonaSchema.safeParse({ ...p, templateId: 'builtin:BGP' }).success).toBe(false)
    const { templateId: _t, ...plain } = p
    expect(PersonaSchema.safeParse(plain).success).toBe(true)
  })
})

describe('persona templates: from a file', () => {
  const ID = 'user:11111111-2222-4333-8444-555555555555'

  it('keeps name, avatar, text and template; always a fresh id; checked by the settings schema', () => {
    const p = parsePersonaFile(JSON.stringify({ id: 'builtin:aira', name: 'Night NOC', avatar: 'builtin:handover', about: 'Calm.', templateId: 'builtin:handover', extra: 1 }), ID)
    expect(p).toEqual({ id: ID, name: 'Night NOC', avatar: 'builtin:handover', about: 'Calm.', templateId: 'builtin:handover' })
    expect(parsePersonaFile('﻿{"name":"Bare"}', ID)).toEqual({ id: ID, name: 'Bare', avatar: 'builtin:aira', about: '' })
  })

  it('refuses what settings would refuse, with a reason', () => {
    expect(() => parsePersonaFile('not json', ID)).toThrow(/not JSON/)
    expect(() => parsePersonaFile('[1]', ID)).toThrow(/not a persona/)
    expect(() => parsePersonaFile(JSON.stringify({ name: '' }), ID)).toThrow(/cannot be used/)
    expect(() => parsePersonaFile(JSON.stringify({ name: 'x', about: 'y'.repeat(1501) }), ID)).toThrow(/cannot be used/)
    expect(() => parsePersonaFile(JSON.stringify({ name: 'x', avatar: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }), ID)).toThrow(/cannot be used/)
    expect(() => parsePersonaFile(JSON.stringify({ name: 'x', about: 'esc \x1b[2J' }), ID)).toThrow(/cannot be used/)
  })

  it('the IPC handler: main picks the file, caps its size, returns a new persona and stores nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'net-persona-'))
    const m = new Map<string, string>()
    const store = new UxStore({ getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string | null) => void (v === null ? m.delete(k) : m.set(k, v)) })
    const lab = { start: async () => ({}) as never, info: () => ({}) as never }
    const run = async (path: string | null) => {
      const h = uxHandlers(store, lab, { openTheme: async () => null, saveTheme: async () => null, openRules: async () => null, saveRules: async () => null, openPersona: async () => path })
      return h['ux:persona:import']!.fn(h['ux:persona:import']!.schema.parse(undefined) as never, { sender: {} } as never)
    }
    expect(await run(null)).toBeNull()
    const big = join(dir, 'big.json')
    writeFileSync(big, 'x'.repeat(64 * 1024 + 1))
    await expect(run(big)).rejects.toThrow(/too large/)
    const ok = join(dir, 'ok.json')
    // builtin:vpn is a retired mascot (1.8.1): a file saved with it still imports.
    writeFileSync(ok, JSON.stringify({ id: 'builtin:aira', name: 'Imported', avatar: 'builtin:vpn', about: 'Short answers.' }))
    const p = (await run(ok)) as Persona
    expect(p.name).toBe('Imported')
    expect(p.id).toMatch(/^user:[0-9a-f-]{36}$/)
    expect(m.size).toBe(0)
  })
})
