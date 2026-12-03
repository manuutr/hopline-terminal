import { describe, expect, it } from 'vitest'
import { KEY_NOTES, SHEET_ORDER, sheetGroup, typingTarget, wantsSheet } from '../src/renderer/src/features/actions/sheet'

/** A focused element that matches `selectors` (comma list) when its own tag/class is in it. */
const el = (matches: boolean) => ({ closest: () => (matches ? ({} as Element) : null) })
const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'repeat', boolean>> = {}) => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  repeat: false,
  ...mods
})

describe('cheat sheet groups (G13)', () => {
  it('reads by task: Sessions, Terminal, Aira, Panels, Window', () => {
    expect(SHEET_ORDER).toEqual(['Sessions', 'Terminal', 'Aira', 'Panels', 'Window'])
    expect(sheetGroup({ id: 'session.quickConnect', category: 'Sessions' })).toBe('Sessions')
    expect(sheetGroup({ id: 'terminal.find', category: 'Terminal' })).toBe('Terminal')
    expect(sheetGroup({ id: 'multi.run', category: 'Automation' })).toBe('Terminal')
    expect(sheetGroup({ id: 'ai.summon', category: 'Assistant' })).toBe('Aira')
    expect(sheetGroup({ id: 'fleet.investigate', category: 'Assistant' })).toBe('Aira')
    expect(sheetGroup({ id: 'pane.splitRight', category: 'Tabs and panes' })).toBe('Panels')
    expect(sheetGroup({ id: 'files.toggle', category: 'Sessions' })).toBe('Panels')
    expect(sheetGroup({ id: 'device.neighbors', category: 'Sessions' })).toBe('Panels')
    expect(sheetGroup({ id: 'view.sidebar', category: 'View' })).toBe('Panels')
    expect(sheetGroup({ id: 'tab.reopen', category: 'Tabs and panes' })).toBe('Window')
    expect(sheetGroup({ id: 'view.zoomIn', category: 'View' })).toBe('Window')
    expect(sheetGroup({ id: 'palette.open', category: 'App' })).toBe('Window')
  })

  it('explains the zoom-out Alt (Ctrl+_ is the device undo)', () => {
    expect(KEY_NOTES['view.zoomOut']).toMatch(/Ctrl\+_/)
  })
})

describe('? opens the sheet only where it types nothing', () => {
  it('opens outside the terminal and fields', () => {
    expect(wantsSheet(key('?'), el(false), false)).toBe(true)
    expect(wantsSheet(key('?'), null, false)).toBe(true)
  })
  it('never in the terminal or a text field (the device context help, a typed ?)', () => {
    expect(typingTarget(el(true))).toBe(true)
    expect(wantsSheet(key('?'), el(true), false)).toBe(false)
  })
  it('never over a dialog, with a modifier, while composing or on repeat', () => {
    expect(wantsSheet(key('?'), el(false), true)).toBe(false)
    expect(wantsSheet(key('?', { ctrlKey: true }), el(false), false)).toBe(false)
    expect(wantsSheet(key('?', { altKey: true }), el(false), false)).toBe(false)
    expect(wantsSheet(key('?', { metaKey: true }), el(false), false)).toBe(false)
    expect(wantsSheet(key('?', { isComposing: true }), el(false), false)).toBe(false)
    expect(wantsSheet(key('?', { repeat: true }), el(false), false)).toBe(false)
    expect(wantsSheet(key('/'), el(false), false)).toBe(false)
  })
})
