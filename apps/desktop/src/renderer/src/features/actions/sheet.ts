/** The keyboard cheat sheet's rules (G13): pure, so they are unit-tested. */
import type { Action } from '../../lib/actions'

/** The sheet's task groups. The registry's categories stay as they are; this only regroups them for reading. */
export type SheetGroup = 'Sessions' | 'Terminal' | 'Aira' | 'Panels' | 'Window'
export const SHEET_ORDER: SheetGroup[] = ['Sessions', 'Terminal', 'Aira', 'Panels', 'Window']

const PANEL_IDS = new Set(['view.sidebar', 'files.toggle', 'workspace.overview', 'activity.open'])

/** Where an action reads best: by the task it is for, not by the file that registers it. */
export function sheetGroup(a: Pick<Action, 'id' | 'category'>): SheetGroup {
  const { id, category } = a
  if (category === 'Assistant' || id.startsWith('fleet.') || id === 'ai.readOnly') return 'Aira'
  if (id.startsWith('pane.') || id.startsWith('device.') || id.startsWith('packets.') || PANEL_IDS.has(id)) return 'Panels'
  if (category === 'Terminal' || category === 'Automation' || id.startsWith('blocks.')) return 'Terminal'
  if (id.startsWith('tab.') || category === 'View' || category === 'App' || category === 'Tabs and panes') return 'Window'
  return 'Sessions'
}

/** One line of why, under a key that looks odd. */
export const KEY_NOTES: Record<string, string> = {
  'view.zoomOut': 'Alt keeps Ctrl+_ for the device’s undo'
}

/** Focus is where `?` is a character: the terminal (the device's context help) or a text field. */
export function typingTarget(el: Pick<Element, 'closest'> | null): boolean {
  if (!el) return false
  return !!el.closest('.xterm, input, textarea, select, [contenteditable=""], [contenteditable="true"], [role=textbox], [role=combobox]')
}

/**
 * `?` opens the sheet only when it would type nothing: never in the terminal or a text field, never
 * with a modifier other than Shift, never over a dialog, never on auto-repeat.
 */
export function wantsSheet(
  e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'repeat'>,
  focused: Pick<Element, 'closest'> | null,
  modal: boolean
): boolean {
  if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) return false
  return !modal && !typingTarget(focused)
}
