import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { uxHandlers, type UxPickers } from '../src/main/ipc/ux'
import { UxStore } from '../src/main/ux'
import { errorText } from '../src/renderer/src/lib/errors'
import { NEW_MENU_DEFAULT, NEW_MENU_ITEMS, TERM_COLOR_KEYS } from '@shared/ux'

const mem = () => {
  const m = new Map<string, string>()
  return new UxStore({ getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string | null) => void (v === null ? m.delete(k) : m.set(k, v)) })
}
const lab = { start: async () => ({ running: true, sessionIds: [], folderId: 'f', ports: {} }) as never, info: () => ({ running: false }) as never }
const call = async (h: ReturnType<typeof uxHandlers>, ch: string, arg?: unknown) => h[ch]!.fn(h[ch]!.schema.parse(arg) as never, { sender: {} } as never)

const term = Object.fromEntries(TERM_COLOR_KEYS.map((k) => [k, '#123456']))
const theme = { id: 'custom-harbor', label: 'Harbor / night', mode: 'dark', term }

describe('ux IPC: main picks and reads the file; a renderer never names a path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hop-ux-'))
  const pickers = (open: string | null, save: string | null = null): UxPickers => ({ openTheme: async () => open, saveTheme: async () => save, openRules: async () => open, saveRules: async () => save })

  it('import: cancelled is null, too large is refused, a bad file explains itself, a good one is parsed but not saved', async () => {
    const store = mem()
    expect(await call(uxHandlers(store, lab, pickers(null)), 'ux:themes:import')).toBeNull()

    const big = join(dir, 'big.json')
    writeFileSync(big, 'x'.repeat(256 * 1024 + 1))
    await expect(call(uxHandlers(store, lab, pickers(big)), 'ux:themes:import')).rejects.toThrow(/too large/)

    const bad = join(dir, 'bad.json')
    writeFileSync(bad, 'not json at all')
    await expect(call(uxHandlers(store, lab, pickers(bad)), 'ux:themes:import')).rejects.toThrow()

    const ok = join(dir, 'ok.json')
    writeFileSync(ok, JSON.stringify({ netairaTheme: 1, ...theme }))
    const parsed = (await call(uxHandlers(store, lab, pickers(ok)), 'ux:themes:import')) as { theme?: { label: string } }
    expect(JSON.stringify(parsed)).toContain('Harbor / night')
    // Nothing is kept until the user keeps it.
    expect(store.themes()).toEqual([])
  })

  it('export writes JSON that reads back, under a safe default name; cancel writes nothing', async () => {
    let asked = ''
    const out = join(dir, 'out.json')
    const h = uxHandlers(mem(), lab, { ...pickers(null), saveTheme: async (n) => ((asked = n), out) })
    expect(await call(h, 'ux:themes:export', theme)).toBe(true)
    expect(asked).toBe('Harbor-night.netaira-theme.json')
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ netairaTheme: 1, id: 'custom-harbor', term: { background: '#123456' } })
    expect(await call(uxHandlers(mem(), lab, pickers(null, null)), 'ux:themes:export', theme)).toBe(false)
  })

  it('every write is validated: a bad theme, an unknown override key or a bad onboarding shape is refused', async () => {
    const h = uxHandlers(mem(), lab, pickers(null))
    expect(() => h['ux:themes:set']!.schema.parse([{ ...theme, id: 'netaira' }])).toThrow()
    expect(() => h['ux:themes:export']!.schema.parse({ ...theme, term: { ...term, background: 'red' } })).toThrow()
    // aiReadOnly is never a per-host setting.
    expect(() => h['ux:overrides:set']!.schema.parse({ folders: { f: { aiReadOnly: false } }, sessions: {} })).toThrow()
    expect(() => h['ux:onboarding:set']!.schema.parse({ stepsDone: 'yes' })).toThrow()
    await call(h, 'ux:overrides:set', { folders: { f: { termFontSize: 16 } }, sessions: {} })
    expect(await call(h, 'ux:overrides:get')).toEqual({ folders: { f: { termFontSize: 16 } }, sessions: {} })
  })
})

describe('ux IPC: highlight rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hop-rules-'))
  const rule = { id: 'r1', pattern: 'deny', match: 'word', caseSensitive: false, fg: 'red', bg: null, bold: true, underline: false, enabled: true }
  const pickers = (open: string | null, save: string | null = null): UxPickers => ({ openTheme: async () => null, saveTheme: async () => null, openRules: async () => open, saveRules: async () => save })

  it('starts with an empty "My rules" set and refuses a hostile pattern on every write', async () => {
    const h = uxHandlers(mem(), lab, pickers(null))
    expect(await call(h, 'ux:rules:get')).toEqual([{ id: 'mine', name: 'My rules', rules: [] }])
    expect(() => h['ux:rules:set']!.schema.parse([{ id: 'mine', name: 'Mine', rules: [{ ...rule, match: 'regex', pattern: '(a+)+$' }] }])).toThrow(/group cannot be repeated/)
    // The built-in set's id is reserved; ids are unique.
    expect(() => h['ux:rules:set']!.schema.parse([{ id: 'network', name: 'Mine', rules: [] }])).toThrow()
    await expect(call(h, 'ux:rules:set', [{ id: 'a', name: 'A', rules: [] }, { id: 'a', name: 'B', rules: [] }])).rejects.toThrow(/same id/)
    await call(h, 'ux:rules:set', [{ id: 'mine', name: 'Mine', rules: [rule] }])
    expect(await call(h, 'ux:rules:get')).toEqual([{ id: 'mine', name: 'Mine', rules: [rule] }])
  })

  it('export then import round-trips with new ids; nothing is stored by an import', async () => {
    const out = join(dir, 'rules.json')
    let asked = ''
    const store = mem()
    const h = uxHandlers(store, lab, { ...pickers(out), saveRules: async (n) => ((asked = n), out) })
    expect(await call(h, 'ux:rules:export', [{ id: 'mine', name: 'Core / ACLs', rules: [rule] }])).toBe(true)
    expect(asked).toBe('Core-ACLs.netaira-rules.json')
    const file = JSON.parse(readFileSync(out, 'utf8'))
    const { id: _id, ...plain } = rule
    expect(file).toEqual({ netairaHighlightRules: 1, sets: [{ name: 'Core / ACLs', rules: [plain] }] })
    const sets = (await call(h, 'ux:rules:import')) as { id: string; name: string; rules: { id: string; pattern: string }[] }[]
    expect(sets).toHaveLength(1)
    expect(sets[0]!.id).toMatch(/^set-[0-9a-f]{8}$/)
    expect(sets[0]!.rules[0]!.id).not.toBe('r1')
    expect(sets[0]!.rules[0]!.pattern).toBe('deny')
    expect(store.highlightRules()).toEqual([{ id: 'mine', name: 'My rules', rules: [] }])
    expect(await call(uxHandlers(mem(), lab, pickers(null)), 'ux:rules:import')).toBeNull()
  })

  it('import names the rule whose pattern is refused, and refuses other files', async () => {
    const evil = join(dir, 'evil.json')
    const bad = { ...rule, match: 'regex', pattern: '(\\w+\\s?)+$' }
    delete (bad as { id?: string }).id
    writeFileSync(evil, JSON.stringify({ netairaHighlightRules: 1, sets: [{ name: 'Evil', rules: [{ ...bad, pattern: 'ok' }, bad] }] }))
    await expect(call(uxHandlers(mem(), lab, pickers(evil)), 'ux:rules:import')).rejects.toThrow(/Rule 2 in Evil: A group cannot be repeated/)
    const other = join(dir, 'other.json')
    writeFileSync(other, JSON.stringify({ netairaTheme: 1 }))
    await expect(call(uxHandlers(mem(), lab, pickers(other)), 'ux:rules:import')).rejects.toThrow(/not a Netaira highlight rules file/)
    const big = join(dir, 'big.json')
    writeFileSync(big, 'x'.repeat(256 * 1024 + 1))
    await expect(call(uxHandlers(mem(), lab, pickers(big)), 'ux:rules:import')).rejects.toThrow(/too large/)
  })
})

describe('errorText', () => {
  it("strips Electron's IPC prefix and keeps plain values", () => {
    expect(errorText(new Error("Error invoking remote method 'audit:list': Error: database is locked"))).toBe('database is locked')
    expect(errorText(new Error('plain'))).toBe('plain')
    expect(errorText('text')).toBe('text')
  })
})

describe('ux IPC: the title bar "+" menu', () => {
  const pickers: UxPickers = { openTheme: async () => null, saveTheme: async () => null, openRules: async () => null, saveRules: async () => null }

  it('defaults to every item, shown, in the built-in order', async () => {
    expect(await call(uxHandlers(mem(), lab, pickers), 'ux:newMenu:get')).toEqual(NEW_MENU_DEFAULT)
  })

  it('stores a new order and hidden items; refuses unknown ids and repeats', async () => {
    const h = uxHandlers(mem(), lab, pickers)
    const order = [...NEW_MENU_ITEMS].reverse()
    expect(await call(h, 'ux:newMenu:set', { order, hidden: ['packets.open'] })).toEqual({ order, hidden: ['packets.open'] })
    expect(await call(h, 'ux:newMenu:get')).toEqual({ order, hidden: ['packets.open'] })
    expect(() => h['ux:newMenu:set']!.schema.parse({ order: ['rm -rf'], hidden: [] })).toThrow()
    expect(() => h['ux:newMenu:set']!.schema.parse({ order: ['session.new', 'session.new'], hidden: [] })).toThrow()
    expect(() => h['ux:newMenu:set']!.schema.parse({ order: [], hidden: [], extra: 1 })).toThrow()
  })

  it('a partial order gets the missing items at the end, shown', async () => {
    const h = uxHandlers(mem(), lab, pickers)
    const got = (await call(h, 'ux:newMenu:set', { order: ['packets.open'], hidden: [] })) as { order: string[] }
    expect(got.order[0]).toBe('packets.open')
    expect([...got.order].sort()).toEqual([...NEW_MENU_ITEMS].sort())
  })

  it('a stored id this build does not know is dropped, not a reset of the whole menu', () => {
    const m = new Map<string, string>([['ux.newMenu', JSON.stringify({ order: ['layout.open', 'gone.item', 'session.new'], hidden: ['gone.item', 'session.new'] })]])
    const store = new UxStore({ getSetting: (k: string) => m.get(k), setSetting: () => {} })
    const got = store.newMenu()
    expect(got.order.slice(0, 2)).toEqual(['layout.open', 'session.new'])
    expect(got.order).toHaveLength(NEW_MENU_ITEMS.length)
    expect(got.hidden).toEqual(['session.new'])
  })
})
