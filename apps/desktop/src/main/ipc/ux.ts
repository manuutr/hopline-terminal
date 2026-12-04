import { randomBytes, randomUUID } from 'node:crypto'
import { open, writeFile } from 'node:fs/promises'
import { toRulesFile } from '@shared/highlight-rules'
import { parseThemeFile, themeFileLimit } from '@shared/theme-file'
import { PERSONAS_POLICY_BUILTIN } from '@shared/persona'
import { parsePersonaFile, PERSONA_FILE_MAX_BYTES } from '../agent/persona'
import type { SimulatorLab } from '../lab'
import { CustomThemeSchema, CustomThemes, ExportRuleSets, HighlightRuleSets, LayoutStoreSchema, NewMenuSchema, Onboarding, OverrideStoreSchema, parseRulesFile, RULES_FILE_MAX_BYTES, type UxStore } from '../ux'
import { handler as h, registerAll, type Handler } from '.'

const none = { parse: (): undefined => undefined }

export interface UxPickers {
  /** Pick a supported palette file, or return null when cancelled. */
  openTheme(): Promise<string | null>
  /** Where to save an exported theme; null when cancelled. */
  saveTheme(defaultName: string): Promise<string | null>
  /** Pick a highlight rules file, or null when cancelled. */
  openRules(): Promise<string | null>
  /** Where to save exported highlight rules; null when cancelled. */
  saveRules(defaultName: string): Promise<string | null>
  /** Pick a persona JSON file, or null when cancelled. */
  openPersona?(): Promise<string | null>
}

/** Read at most `limit` bytes of a picked file, refusing anything larger or not a plain file. */
async function readCapped(path: string, limit: number, tooLarge: string): Promise<Buffer> {
  const file = await open(path, 'r')
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size > limit) throw new Error(tooLarge)
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of file.createReadStream({ end: limit, autoClose: false })) {
      length += chunk.length
      if (length > limit) throw new Error(tooLarge)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks, length)
  } finally { await file.close() }
}

/** Onboarding, per-host overrides, custom themes, saved layouts and the bundled lab. Exported for the IPC contract test. */
export function uxHandlers(store: UxStore, lab: Pick<SimulatorLab, 'start' | 'info'> | undefined, pickers: UxPickers, opts: { reopenLastLayout?: () => boolean; builtinPersonasOnly?: () => boolean } = {}): Record<string, Handler> {
  // "Reopen last layout on launch" is answered once per app run: the first window gets it, a
  // window opened later (or a reload) starts empty.
  let launchAnswered = false
  return {
    'ux:onboarding:get': h(none, () => store.onboarding()),
    'ux:onboarding:set': h(Onboarding, (s) => store.setOnboarding(s)),
    'ux:overrides:get': h(none, () => store.overrides()),
    'ux:overrides:set': h(OverrideStoreSchema, (s) => store.setOverrides(s)),
    'ux:layouts:get': h(none, () => store.layouts()),
    'ux:layouts:set': h(LayoutStoreSchema, (s) => store.setLayouts(s)),
    'ux:layouts:launch': h(none, () => {
      if (launchAnswered) return null
      launchAnswered = true
      return opts.reopenLastLayout?.() ? store.lastLayout() : null
    }),
    'ux:newMenu:get': h(none, () => store.newMenu()),
    'ux:newMenu:set': h(NewMenuSchema, (m) => store.setNewMenu(m)),
    'ux:themes:get': h(none, () => store.themes()),
    'ux:themes:set': h(CustomThemes, (list) => store.setThemes(list)),
    /** Pick a file in main's own dialog and parse it; nothing is saved until the user keeps it. */
    'ux:themes:import': h(none, async () => {
      const path = await pickers.openTheme()
      if (!path) return null
      const bytes = await readCapped(path, themeFileLimit(path), 'That file is too large for a theme')
      const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe
      return parseThemeFile(path, bytes.toString(utf16 ? 'utf16le' : 'utf8'))
    }),
    'ux:themes:export': h(CustomThemeSchema, async (t) => {
      const path = await pickers.saveTheme(`${t.label.replace(/[^\w.-]+/g, '-')}.netaira-theme.json`)
      if (!path) return false
      await writeFile(path, JSON.stringify({ netairaTheme: 1, ...t }, null, 2) + '\n', 'utf8')
      return true
    }),
    'ux:rules:get': h(none, () => store.highlightRules()),
    'ux:rules:set': h(HighlightRuleSets, (list) => store.setHighlightRules(list)),
    /** Main's picker; every pattern is validated and every set gets new ids. Nothing is stored. */
    'ux:rules:import': h(none, async () => {
      const path = await pickers.openRules()
      if (!path) return null
      const bytes = await readCapped(path, RULES_FILE_MAX_BYTES, 'That file is too large for highlight rules')
      return parseRulesFile(bytes.toString('utf8'), () => randomBytes(4).toString('hex'))
    }),
    'ux:rules:export': h(ExportRuleSets, async (sets) => {
      const path = await pickers.saveRules(`${sets[0]!.name.replace(/[^\w.-]+/g, '-')}.netaira-rules.json`)
      if (!path) return false
      await writeFile(path, JSON.stringify(toRulesFile(sets), null, 2) + '\n', 'utf8')
      return true
    }),
    /** Persona templates › From a file: main's picker, then the settings schema with a fresh id. Nothing is stored. */
    'ux:persona:import': h(none, async () => {
      if (opts.builtinPersonasOnly?.()) throw new Error(PERSONAS_POLICY_BUILTIN)
      const path = await pickers.openPersona?.()
      if (!path) return null
      const bytes = await readCapped(path, PERSONA_FILE_MAX_BYTES, 'That file is too large for a persona')
      return parsePersonaFile(bytes.toString('utf8'), `user:${randomUUID()}`)
    }),
    ...(__NETAIRA_DEV_LAB__ && lab ? {
      'lab:info': h(none, () => lab.info()),
      'lab:start': h(none, () => lab.start())
    } : {})
  }
}

export function registerUxIpc(store: UxStore, lab: SimulatorLab | undefined, pickers: UxPickers, opts: { reopenLastLayout?: () => boolean; builtinPersonasOnly?: () => boolean } = {}): void {
  registerAll(uxHandlers(store, lab, pickers, opts))
}
