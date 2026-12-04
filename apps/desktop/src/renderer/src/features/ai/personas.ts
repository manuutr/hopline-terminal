import { create } from 'zustand'
import {
  activePersona,
  BUILTIN_PERSONAS,
  builtinPersona,
  DEFAULT_PERSONA_ID,
  isBuiltinPersona,
  newPersonaId,
  PERSONA_LIMITS,
  personaOfTemplate,
  resolvePersonas,
  templatePersona,
  templateUse,
  type Persona,
  type PersonaTemplate,
  PERSONAS_POLICY_BUILTIN
} from '@shared/persona'
import { useLocks, useTrust } from '../trust/store'
import { toast } from '../../lib/notify'

export { newPersonaId }
import type { Settings } from '@shared/types'
import { notifyError } from '../../lib/connect'
import { useUi } from '../../store'

/**
 * Persona changes save at once (like the log folder), through `settings:update`; main validates
 * every persona with the same rules (main/ipc/schemas.ts). Only what differs from the shipped
 * built-ins is stored (shared/persona.ts).
 */

/** The persona dialog: closed, a new persona (optionally prefilled), or editing one. */
export type PersonaDialogState = null | { mode: 'new'; from?: Persona } | { mode: 'edit'; persona: Persona }
/** `seq` counts openings, so each one starts a fresh form. */
export const usePersonaDialog = create<{ open: PersonaDialogState; seq: number; set: (open: PersonaDialogState) => void }>((set) => ({
  open: null,
  seq: 0,
  set: (open) => set((s) => ({ open, seq: open ? s.seq + 1 : s.seq }))
}))

/** The team policy's `personas: "builtin"` (docs/POLICY.md): only the built-ins, as shipped. */
export const builtinPersonasOnly = (): boolean => !!useTrust.getState().policy.locks.builtinPersonasOnly
/** Refuse a custom persona under the policy, saying why. True when refused. */
function lockedOut(): boolean {
  if (!builtinPersonasOnly()) return false
  toast(PERSONAS_POLICY_BUILTIN, { id: 'personas-policy' })
  return true
}

export function usePersonas(): { all: Persona[]; active: Persona; stored: Persona[] } {
  const settings = useUi((s) => s.settings)
  const only = !!useLocks().builtinPersonasOnly
  return personasOf(settings, only)
}

/** Stored personas (custom, edited built-ins) are ignored under the policy, as main ignores them. */
export function personasOf(settings: Settings | null, only = builtinPersonasOnly()): { all: Persona[]; active: Persona; stored: Persona[] } {
  const stored = only ? [] : settings?.assistantPersonas ?? []
  return { all: resolvePersonas(stored), active: activePersona({ assistantPersonas: stored, assistantPersonaId: settings?.assistantPersonaId }), stored }
}

async function save(patch: Pick<Partial<Settings>, 'assistantPersonas' | 'assistantPersonaId'>): Promise<boolean> {
  try {
    useUi.getState().setSettings(await window.netaira.settings.update(patch))
    return true
  } catch (e) {
    notifyError('Could not save the persona', e)
    return false
  }
}

const stored = (): Persona[] => useUi.getState().settings?.assistantPersonas ?? []

/** Create or update a persona. A built-in saved back to its shipped text is no longer stored. */
export async function savePersona(p: Persona, use = false): Promise<boolean> {
  if (lockedOut()) return false
  const list = stored()
  const shipped = builtinPersona(p.id)
  const same = shipped && shipped.name === p.name && shipped.about === p.about && shipped.avatar === p.avatar
  const next = same ? list.filter((x) => x.id !== p.id) : list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]
  if (next.length > PERSONA_LIMITS.count) {
    notifyError('Could not save the persona', new Error(`Up to ${PERSONA_LIMITS.count} personas of your own (edited built-ins count). Delete one first.`))
    return false
  }
  return save({ assistantPersonas: next, ...(use ? { assistantPersonaId: p.id } : {}) })
}

export const activatePersona = (id: string): Promise<boolean> => save({ assistantPersonaId: id })

/** Delete one of the user's personas; the active one falls back to Aira. */
export function deletePersona(id: string): Promise<boolean> {
  if (isBuiltinPersona(id)) return Promise.resolve(false)
  const active = useUi.getState().settings?.assistantPersonaId
  return save({ assistantPersonas: stored().filter((p) => p.id !== id), ...(active === id ? { assistantPersonaId: DEFAULT_PERSONA_ID } : {}) })
}

/** Put a built-in back to its shipped name, avatar and text. */
export const resetPersona = (id: string): Promise<boolean> => save({ assistantPersonas: stored().filter((p) => p.id !== id) })


/** A copy under a new id, opened in the dialog so it can be renamed. A copy is not "from" the template. */
export function duplicatePersona(p: Persona): void {
  if (lockedOut()) return
  const name = `${p.name} copy`.slice(0, PERSONA_LIMITS.name)
  const { templateId: _from, ...rest } = p
  usePersonaDialog.getState().set({ mode: 'new', from: { ...rest, id: newPersonaId(), name } })
}

// ------------------------------------------------------------------ templates gallery

/**
 * The Persona templates gallery (PersonaGallery.tsx): closed, or open. `pick` is set when the
 * persona dialog's Template button opened it: choosing a template then fills that open form
 * instead of starting a new one.
 */
export const usePersonaGallery = create<{ open: boolean; seq: number; pick: ((p: Persona) => void) | null; show(pick?: (p: Persona) => void): void; close(): void }>((set) => ({
  open: false,
  seq: 0,
  pick: null,
  show: (pick) => set((s) => ({ open: true, seq: s.seq + 1, pick: pick ?? null })),
  close: () => set({ open: false })
}))

export const openPersonaGallery = (): void => usePersonaGallery.getState().show()

/** Use a template from the gallery: fill the open form, switch to its persona, or open New persona prefilled. */
export function applyTemplate(t: PersonaTemplate): void {
  const gallery = usePersonaGallery.getState()
  const pick = gallery.pick
  gallery.close()
  // Filling a form: the four built-ins are not recorded as a source (they are always in the menu).
  if (pick) return pick(BUILTIN_PERSONAS.some((b) => b.id === t.id) ? templatePersona(t) : personaOfTemplate(t))
  const { all, active } = personasOf(useUi.getState().settings)
  const use = templateUse(t, all, active.id)
  if (use.kind === 'switch') void activatePersona(use.persona.id)
  else if (use.kind === 'create' && !lockedOut()) usePersonaDialog.getState().set({ mode: 'new', from: personaOfTemplate(t) })
}

/** "From a file": main picks and checks the file; it opens in New persona (or fills the open form). Nothing is saved yet. */
export async function importPersonaFile(): Promise<void> {
  if (lockedOut()) return
  let p: Persona | null
  try {
    p = await window.netaira.ux.importPersona()
  } catch (e) {
    notifyError('Could not import the persona', e)
    return
  }
  if (!p) return
  const gallery = usePersonaGallery.getState()
  const pick = gallery.pick
  gallery.close()
  if (pick) pick(p)
  else usePersonaDialog.getState().set({ mode: 'new', from: p })
}

/** "Blank persona": New persona, empty. */
export function blankPersona(): void {
  if (lockedOut()) return
  usePersonaGallery.getState().close()
  usePersonaDialog.getState().set({ mode: 'new' })
}
