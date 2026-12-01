import { create } from 'zustand'
import { DEFAULT_SETS, selectedRules, type HighlightRuleSet } from '@shared/highlight-rules'
import { compileRules, type PaintRule } from '../../lib/highlight'

interface RulesState {
  list: HighlightRuleSet[]
  load: () => Promise<void>
  /** Persist the whole list (main validates every pattern again). */
  save: (list: HighlightRuleSet[]) => Promise<void>
}

/** The engineer's highlight rule sets, stored in main under their own key (like custom themes). */
export const useHighlightRules = create<RulesState>((set) => ({
  list: DEFAULT_SETS,
  load: async () => set({ list: await window.hopline.ux.rules.get() }),
  save: async (list) => set({ list: await window.hopline.ux.rules.set(list) })
}))

// Compiled rules per selection, dropped whenever the stored list changes. The terminal asks on
// every chunk of output, so this must be a lookup, not a compile.
let cacheFor: HighlightRuleSet[] | null = null
const cache = new Map<string, readonly PaintRule[]>()

/** The compiled rules for a terminal whose settings select `selection`. */
export function paintRules(selection: readonly string[] | undefined): readonly PaintRule[] {
  if (!selection?.length) return []
  const list = useHighlightRules.getState().list
  if (cacheFor !== list) {
    cacheFor = list
    cache.clear()
  }
  const key = selection.join('\n')
  let rules = cache.get(key)
  if (!rules) cache.set(key, (rules = compileRules(selectedRules(list, selection))))
  return rules
}
