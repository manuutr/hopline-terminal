/**
 * Summon preferences kept on this machine (like the inline hints governor, lib/hints.ts): applied
 * at once from Settings › Assistant, not with the form's Save.
 */
const KEY = 'hopline.summon'

interface Prefs {
  /** Double-tap Ctrl (⌘ on macOS) opens the summon bar. Off by default. */
  doubleTap: boolean
}

function load(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '') as Partial<Prefs>
    return { doubleTap: v.doubleTap === true }
  } catch {
    return { doubleTap: false }
  }
}

let state: Prefs = typeof localStorage === 'undefined' ? { doubleTap: false } : load()
const listeners = new Set<() => void>()

export const doubleTapEnabled = (): boolean => state.doubleTap

export function setDoubleTap(on: boolean): void {
  state = { ...state, doubleTap: on }
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    /* storage unavailable: keep the in-memory state */
  }
  for (const l of listeners) l()
}

export function subscribeSummonPrefs(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
